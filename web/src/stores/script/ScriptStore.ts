/**
 * ScriptStore
 *
 * Singleton Zustand store for the Script workspace surface. Like the
 * storyboard (and unlike the timeline's per-editor document store), every open
 * script lives in one `scripts` map keyed by ref id, so a script's cast + lines
 * survive tab switches without a provider wrapper.
 *
 * A script inverts the timeline transcript's ownership: text is the source of
 * truth, audio is derived. Each line is voiced into one or more takes (audio
 * assets with word timings); the current take is what "send to timeline" and
 * play-through use.
 *
 * Usage:
 *   const script = useScript(scriptId);            // reactive script view
 *   useScriptStore.getState().addLine(scriptId);   // mutate
 */

import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  paceSpeed,
  type CreativeContext,
  type DocumentCheckpointOutcome,
  type DocumentHistorySummary,
  type ScriptDocumentDelta,
  type ScriptLinePatch,
  type ScriptOperation
} from "@nodetool-ai/protocol";
import type { ScriptSetup } from "@nodetool-ai/protocol/api-schemas/scripts.js";
import type { OptimisticApplyResult } from "@nodetool-ai/document-services/optimistic";
import {
  pushHistory,
  undoHistory,
  redoHistory,
  clearHistory,
  canUndo,
  canRedo,
  rebaseHistoryForMerge,
  type HistoryMap
} from "../documentHistory";
import { rebaseDocumentSnapshots } from "../documentMerge";
import { scriptMergeAdapter, type ScriptMergeDoc } from "./merge";
import {
  applyScriptDeltaToDraft,
  liveDocumentToScriptDraft,
  scriptDraftToLiveDocument,
  type ScriptLiveDocument,
  type ScriptLiveOpOptions,
  type ScriptLiveSession
} from "./scriptLiveSession";

// ── Types ────────────────────────────────────────────────────────────────────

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

// ── Helpers ──────────────────────────────────────────────────────────────────

let counter = 0;
const uid = (prefix: string): string =>
  `${prefix}_${Date.now().toString(36)}_${(counter++).toString(36)}`;

const emptyScript = (id: string): ScriptDraft => ({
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
type Track = false | { coalesceKey?: string };

/**
 * Apply `mutate` to the script with `scriptId`. Returns the SAME state when the
 * script is absent or `mutate` returns `null`, so no-op edits don't churn
 * subscribers. Stamps `updatedAt` and records an undo checkpoint (unless
 * `track` is false) on every real mutation.
 */
const withScript = (
  state: ScriptStoreState,
  scriptId: string,
  mutate: (script: ScriptDraft) => ScriptDraft | null,
  track: Track = {}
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
function toLiveLinePatch(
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
const mapLine = (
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
const keepUntracked = (
  restored: ScriptDraft,
  current: ScriptDraft
): ScriptDraft => ({
  ...restored,
  timelineId: current.timelineId,
  storyboardId: current.storyboardId,
  setup: current.setup
});

// ── Store ────────────────────────────────────────────────────────────────────

export const useScriptStore = create<ScriptStoreState>((set, get) => {
  const getActiveSession = (scriptId: string): ScriptLiveSession | null => {
    const session = get().liveSessions[scriptId];
    return session && !session.isDisposed() ? session : null;
  };

  const dispatchLiveOp = (
    scriptId: string,
    op: ScriptOperation,
    options?: ScriptLiveOpOptions
  ): { handled: boolean; result: OptimisticApplyResult | null } => {
    const session = getActiveSession(scriptId);
    if (!session) {
      return { handled: false, result: null };
    }
    const wasReady = session.isReady();
    const result = session.applyOp(op, options);
    if (wasReady) {
      return { handled: true, result };
    }
    return { handled: false, result: null };
  };

  return {
    scripts: {},
    serverRevisions: {},
    saveStatus: {},
    voicingLineIds: {},
    history: {},
    liveSessions: {},
    liveHistories: {},
    liveRevisions: {},

    attachLiveSession: (scriptId, session) => {
      const prev = get().liveSessions[scriptId];
      if (prev && prev !== session) {
        prev.dispose();
      }
      set((state) => ({
        liveSessions: { ...state.liveSessions, [scriptId]: session },
        liveHistories: {
          ...state.liveHistories,
          [scriptId]: session.getHistorySummary()
        },
        liveRevisions: {
          ...state.liveRevisions,
          [scriptId]: session.getConfirmedRevision()
        },
        history: clearHistory(state.history, scriptId)
      }));
      void session.ready.catch(() => {
        if (get().liveSessions[scriptId] === session) {
          get().detachLiveSession(scriptId);
        }
      });
    },

    detachLiveSession: (scriptId) => {
      const current = get().liveSessions[scriptId];
      if (current) {
        current.dispose();
      }
      set((state) => {
        if (
          !(scriptId in state.liveSessions) &&
          !(scriptId in state.liveHistories) &&
          !(scriptId in state.liveRevisions)
        ) {
          return state;
        }
        const liveSessions = { ...state.liveSessions };
        delete liveSessions[scriptId];
        const liveHistories = { ...state.liveHistories };
        delete liveHistories[scriptId];
        const liveRevisions = { ...state.liveRevisions };
        delete liveRevisions[scriptId];
        return { liveSessions, liveHistories, liveRevisions };
      });
    },

    applyLiveDelta: (scriptId, delta) =>
      set((state) => {
        const current = state.scripts[scriptId];
        if (!current) {
          return state;
        }
        return {
          scripts: {
            ...state.scripts,
            [scriptId]: applyScriptDeltaToDraft(current, delta)
          }
        };
      }),

    applyLiveSnapshot: (scriptId, doc, revision) =>
      set((state) => ({
        scripts: {
          ...state.scripts,
          [scriptId]: liveDocumentToScriptDraft(
            scriptId,
            doc,
            state.scripts[scriptId]
          )
        },
        liveRevisions: { ...state.liveRevisions, [scriptId]: revision }
      })),

    setLiveHistory: (scriptId, history) =>
      set((state) => ({
        liveHistories: { ...state.liveHistories, [scriptId]: history }
      })),

    setLiveRevision: (scriptId, revision) =>
      set((state) =>
        state.liveRevisions[scriptId] === revision
          ? state
          : {
              liveRevisions: { ...state.liveRevisions, [scriptId]: revision }
            }
      ),

    applyLiveOp: (scriptId, op, options) => {
      const session = getActiveSession(scriptId);
      if (!session) {
        return null;
      }
      return session.applyOp(op, options);
    },

    applyLiveBatch: (scriptId, ops, options) => {
      const session = getActiveSession(scriptId);
      if (!session) {
        return null;
      }
      return session.applyBatch(ops, options);
    },

    checkpoint: async (scriptId, options) => {
      const session = getActiveSession(scriptId);
      if (!session) {
        return null;
      }
      return session.checkpoint(options);
    },

    undo: (scriptId) => {
      const session = getActiveSession(scriptId);
      if (session) {
        session.undo();
        return;
      }
      set((state) => {
        const current = state.scripts[scriptId];
        if (!current) return state;
        const result = undoHistory(state.history, scriptId, current);
        if (!result) return state;
        return {
          scripts: {
            ...state.scripts,
            [scriptId]: {
              ...keepUntracked(result.restored, current),
              updatedAt: Date.now()
            }
          },
          history: result.history
        };
      });
    },

    redo: (scriptId) => {
      const session = getActiveSession(scriptId);
      if (session) {
        session.redo();
        return;
      }
      set((state) => {
        const current = state.scripts[scriptId];
        if (!current) return state;
        const result = redoHistory(state.history, scriptId, current);
        if (!result) return state;
        return {
          scripts: {
            ...state.scripts,
            [scriptId]: {
              ...keepUntracked(result.restored, current),
              updatedAt: Date.now()
            }
          },
          history: result.history
        };
      });
    },

    setServerRevision: (scriptId, revision) =>
      set((state) => {
        const serverRevisions = { ...state.serverRevisions };
        if (revision === null) delete serverRevisions[scriptId];
        else serverRevisions[scriptId] = revision;
        return { serverRevisions };
      }),

    setSaveStatus: (scriptId, status) =>
      set((state) =>
        state.saveStatus[scriptId] === status
          ? state
          : { saveStatus: { ...state.saveStatus, [scriptId]: status } }
      ),

    ensureScript: (id) =>
      set((state) =>
        state.scripts[id]
          ? state
          : { scripts: { ...state.scripts, [id]: emptyScript(id) } }
      ),

    setSectionLines: (scriptId, sectionId, lines) => {
      if (
        dispatchLiveOp(scriptId, {
          op: "setScriptSectionLines",
          sectionId,
          lines
        }).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (script) => {
          const sections = script.sections.map((section) =>
            section.id === sectionId ? { ...section, lines } : section
          );
          if (
            sections.every(
              (section, i) => section === script.sections[i]
            )
          ) {
            return null;
          }
          return { ...script, sections };
        })
      );
    },

    loadScript: (id, script, options) => {
      const session = getActiveSession(id);
      const prev = get().scripts[id];
      const next: ScriptDraft = {
        ...emptyScript(id),
        ...script,
        id,
        updatedAt: Date.now()
      };
      if (session) {
        if (options?.checkpoint) {
          const liveDoc = scriptDraftToLiveDocument(next);
          const replaceOp: ScriptOperation = {
            op: "replaceScript",
            document: {
              cast: liveDoc.cast ?? [],
              sections: liveDoc.sections,
              ...(liveDoc.setup !== null &&
                liveDoc.setup !== undefined && { setup: liveDoc.setup }),
              ...(liveDoc.creative_context !== undefined && {
                creative_context: liveDoc.creative_context
              }),
              ...(liveDoc.templateId !== undefined && {
                templateId: liveDoc.templateId
              })
            } as Extract<ScriptOperation, { op: "replaceScript" }>["document"],
            ...(next.title.length > 0 && { name: next.title }),
            timelineId: next.timelineId,
            storyboardId: next.storyboardId
          };
          if (session.isReady()) {
            const res = session.applyOp(replaceOp, { label: "Restore script" });
            if (res && !res.ok) {
              set((state) => ({
                saveStatus: { ...state.saveStatus, [id]: "error" }
              }));
              return;
            }
            const optDoc = session.getOptimisticDoc();
            if (optDoc) {
              set((state) => ({
                scripts: {
                  ...state.scripts,
                  [id]: liveDocumentToScriptDraft(id, optDoc, next)
                }
              }));
            }
            return;
          }
          // Session initializing: buffer the restore op AND show it locally.
          session.applyOp(replaceOp, { label: "Restore script" });
          set((state) => ({
            scripts: { ...state.scripts, [id]: next }
          }));
          return;
        }
        // External load/restore while live session is attached: reconcile
        // the session instead of letting Zustand diverge from WASM.
        if (session.isReady()) {
          void session.reconcile();
          return;
        }
      }
      set((state) => {
        const patch: Partial<ScriptStoreState> = {
          scripts: { ...state.scripts, [id]: next }
        };
        const liveSession = state.liveSessions[id];
        if (
          options?.checkpoint &&
          prev &&
          (!liveSession || liveSession.isDisposed())
        ) {
          patch.history = pushHistory(
            state.history,
            id,
            prev,
            null,
            Date.now()
          );
        }
        return patch;
      });
    },

    applyMerged: (id, script) =>
      set((state) => {
        const previous = state.scripts[id];
        const liveSession = state.liveSessions[id];
        const rebase =
          previous && (!liveSession || liveSession.isDisposed())
            ? rebaseHistoryForMerge(state.history, id, (checkpoint) => {
                // SAFETY: ScriptDraft and ScriptMergeDoc contain the same merged
                // fields; the former retains store metadata alongside them.
                const [rebased] = rebaseDocumentSnapshots(
                  [checkpoint as unknown as ScriptMergeDoc],
                  previous as unknown as ScriptMergeDoc,
                  script as unknown as ScriptMergeDoc,
                  scriptMergeAdapter
                );
                return rebased as unknown as ScriptDraft;
              })
            : state.history;
        return {
          scripts: {
            ...state.scripts,
            [id]: { ...script, id, updatedAt: Date.now() }
          },
          history: rebase
        };
      }),

    removeScript: (id) => {
      const liveSession = get().liveSessions[id];
      if (liveSession) {
        liveSession.dispose();
      }
      set((state) => {
        // Clear all maps if any still holds the id — a script entry can be
        // gone while its revision/status/liveSession linger (e.g. after a failed create).
        if (
          !(id in state.scripts) &&
          !(id in state.serverRevisions) &&
          !(id in state.saveStatus) &&
          !(id in state.liveSessions)
        ) {
          return state;
        }
        const scripts = { ...state.scripts };
        delete scripts[id];
        const serverRevisions = { ...state.serverRevisions };
        delete serverRevisions[id];
        const saveStatus = { ...state.saveStatus };
        delete saveStatus[id];
        const liveSessions = { ...state.liveSessions };
        delete liveSessions[id];
        const liveHistories = { ...state.liveHistories };
        delete liveHistories[id];
        const liveRevisions = { ...state.liveRevisions };
        delete liveRevisions[id];
        return {
          scripts,
          serverRevisions,
          saveStatus,
          liveSessions,
          liveHistories,
          liveRevisions,
          history: clearHistory(state.history, id)
        };
      });
    },

    getScript: (id) => get().scripts[id],

    setTitle: (scriptId, title) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "setScriptMeta", name: title },
          { groupId: "title", label: "Rename script" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(
          state,
          scriptId,
          (s) => (s.title === title ? s : { ...s, title }),
          { coalesceKey: "title" }
        )
      );
    },

    setCreativeContext: (scriptId, creativeContext) => {
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "setScriptMeta",
            creative_context: creativeContext ?? null
          },
          { groupId: "creative-context", label: "Update creative context" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(
          state,
          scriptId,
          (script) => {
            if (
              JSON.stringify(script.creativeContext ?? null) ===
              JSON.stringify(creativeContext ?? null)
            ) {
              return script;
            }
            if (creativeContext === undefined) {
              const next = { ...script };
              delete next.creativeContext;
              return next;
            }
            return { ...script, creativeContext };
          },
          { coalesceKey: "creative-context" }
        )
      );
    },

    setSetup: (scriptId, patch) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "setScriptSetup", patch },
          { groupId: `setup:${Object.keys(patch).sort().join(",")}` }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(
          state,
          scriptId,
          (s) => ({
            ...s,
            setup: { stage: "idea", brief: "", ...s.setup, ...patch }
          }),
          // Setup is where the creator is standing, not an authoring edit: an
          // undo checkpoint per keystroke of the brief would bury the edits they
          // actually want back.
          false
        )
      );
    },

    applyWrittenScript: (scriptId, written) => {
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "applyWrittenScript",
            cast: written.cast.map((sp) => ({ id: sp.id, name: sp.name })),
            sections: written.sections.map((sec) => ({
              id: sec.id,
              title: sec.title,
              lines: sec.lines.map((l) => ({ ...l }))
            }))
          },
          { label: "Apply written script" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (script) => {
          const heldLines = new Map(
            script.sections.flatMap((section) =>
              section.lines.map((line) => [line.id, line] as const)
            )
          );
          const heldSpeakers = new Map(
            script.cast.map((speaker) => [speaker.id, speaker] as const)
          );
          return {
            ...script,
            cast: written.cast.map((speaker) => {
              const held = heldSpeakers.get(speaker.id);
              return held ? { ...held, name: speaker.name } : { ...speaker };
            }),
            sections: written.sections.map((section) => ({
              id: section.id,
              title: section.title,
              lines: section.lines.map((line) => {
                const held = heldLines.get(line.id);
                return {
                  ...held,
                  id: line.id,
                  speakerId: line.speakerId,
                  text: line.text,
                  direction: line.direction,
                  targetDurationMs: line.targetDurationMs,
                  takes: held?.takes ?? [],
                  currentTakeId: held?.currentTakeId ?? null
                };
              })
            }))
          };
        })
      );
    },

    setTimelineLink: (scriptId, timelineId) => {
      if (
        dispatchLiveOp(scriptId, { op: "setScriptMeta", timelineId }).handled
      ) {
        return;
      }
      set((state) =>
        withScript(
          state,
          scriptId,
          (s) => (s.timelineId === timelineId ? s : { ...s, timelineId }),
          // A timeline handoff isn't an authoring edit — keep it out of undo.
          false
        )
      );
    },

    setStoryboardLink: (scriptId, storyboardId) => {
      if (
        dispatchLiveOp(scriptId, { op: "setScriptMeta", storyboardId }).handled
      ) {
        return;
      }
      set((state) =>
        withScript(
          state,
          scriptId,
          (s) => (s.storyboardId === storyboardId ? s : { ...s, storyboardId }),
          // A link handoff isn't an authoring edit — keep it out of undo.
          false
        )
      );
    },

    clearStoryboardLink: (storyboardId) => {
      const state = get();
      const linked = Object.values(state.scripts).filter(
        (script) => script.storyboardId === storyboardId
      );
      if (linked.length === 0) {
        return;
      }
      const unattached: ScriptDraft[] = [];
      for (const script of linked) {
        if (
          !dispatchLiveOp(script.id, {
            op: "setScriptMeta",
            storyboardId: null
          }).handled
        ) {
          unattached.push(script);
        }
      }
      if (unattached.length === 0) {
        return;
      }
      set((s) => {
        const scripts = { ...s.scripts };
        for (const script of unattached) {
          if (scripts[script.id]?.storyboardId === storyboardId) {
            scripts[script.id] = {
              ...scripts[script.id],
              storyboardId: null,
              updatedAt: Date.now()
            };
          }
        }
        return { scripts };
      });
    },

    addSpeaker: (scriptId, speaker) => {
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "addScriptSpeaker",
            speakerId: speaker.id,
            name: speaker.name,
            ...(speaker.color !== undefined && { color: speaker.color }),
            ...(speaker.voice !== undefined && { voice: speaker.voice }),
            ...(speaker.entityId !== undefined && {
              entityId: speaker.entityId
            })
          },
          { label: "Add speaker" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) => ({
          ...s,
          cast: [...s.cast, speaker]
        }))
      );
    },

    updateSpeaker: (scriptId, speakerId, patch) => {
      const livePatch: {
        name?: string;
        color?: string | null;
        voice?: VoiceBinding | null;
        entityId?: string | null;
      } = {};
      if ("name" in patch && patch.name !== undefined) {
        livePatch.name = patch.name;
      }
      if ("color" in patch) {
        livePatch.color = patch.color ?? null;
      }
      if ("voice" in patch) {
        livePatch.voice = patch.voice ?? null;
      }
      if ("entityId" in patch) {
        livePatch.entityId = patch.entityId ?? null;
      }
      const keys = Object.keys(patch).sort().join(",");
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "updateScriptSpeaker",
            speakerId,
            patch: livePatch
          },
          {
            groupId: `speaker:${speakerId}:${keys}`,
            label: "Update speaker"
          }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) => {
          const cast = s.cast.map((sp) =>
            sp.id === speakerId ? { ...sp, ...patch } : sp
          );
          return { ...s, cast };
        })
      );
    },

    removeSpeaker: (scriptId, speakerId) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "removeScriptSpeaker", speakerId },
          { label: "Remove speaker" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) => {
          const cast = s.cast.filter((sp) => sp.id !== speakerId);
          if (cast.length === s.cast.length) return s;
          // Unassign the removed speaker from every line.
          const sections = s.sections.map((section) => ({
            ...section,
            lines: section.lines.map((line) =>
              line.speakerId === speakerId
                ? { ...line, speakerId: null }
                : line
            )
          }));
          return { ...s, cast, sections };
        })
      );
    },

    addSection: (scriptId, section) => {
      const id = section?.id ?? uid("sec");
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "addScriptSection",
            sectionId: id,
            ...(section?.title !== undefined && { title: section.title }),
            ...(section?.lines !== undefined && { lines: section.lines })
          },
          { label: "Add section" }
        ).handled
      ) {
        return id;
      }
      set((state) =>
        withScript(state, scriptId, (s) => ({
          ...s,
          sections: [
            ...s.sections,
            { id, title: section?.title, lines: section?.lines ?? [] }
          ]
        }))
      );
      return id;
    },

    setSectionTitle: (scriptId, sectionId, title) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "setScriptSectionTitle", sectionId, title },
          { groupId: `section:${sectionId}`, label: "Rename section" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(
          state,
          scriptId,
          (s) => ({
            ...s,
            sections: s.sections.map((section) =>
              section.id === sectionId ? { ...section, title } : section
            )
          }),
          { coalesceKey: `section:${sectionId}` }
        )
      );
    },

    removeSection: (scriptId, sectionId) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "removeScriptSection", sectionId },
          { label: "Remove section" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) => {
          const sections = s.sections.filter((sec) => sec.id !== sectionId);
          return sections.length === s.sections.length
            ? s
            : { ...s, sections };
        })
      );
    },

    addLine: (scriptId, sectionId) => {
      const lineId = uid("line");
      const newSectionId =
        (get().scripts[scriptId]?.sections.length ?? 0) === 0
          ? uid("sec")
          : undefined;
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "addScriptLine",
            lineId,
            ...(sectionId !== undefined && { sectionId }),
            ...(newSectionId !== undefined && { newSectionId })
          },
          { label: "Add line" }
        ).handled
      ) {
        return lineId;
      }
      const newLine: ScriptLine = { id: lineId, text: "", takes: [] };
      set((state) =>
        withScript(state, scriptId, (s) => {
          // No target section (or none exist yet): append to the last section,
          // creating one when the script is empty.
          let sections = s.sections;
          if (sections.length === 0) {
            sections = [{ id: newSectionId ?? uid("sec"), lines: [newLine] }];
            return { ...s, sections };
          }
          const targetId = sectionId ?? sections[sections.length - 1].id;
          return {
            ...s,
            sections: sections.map((section) =>
              section.id === targetId
                ? { ...section, lines: [...section.lines, newLine] }
                : section
            )
          };
        })
      );
      return lineId;
    },

    insertLine: (scriptId, sectionId, index) => {
      const lineId = uid("line");
      const clampedIndex = Math.max(0, Math.floor(index));
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "insertScriptLine",
            sectionId,
            index: clampedIndex,
            lineId
          },
          { label: "Insert line" }
        ).handled
      ) {
        return lineId;
      }
      const newLine: ScriptLine = { id: lineId, text: "", takes: [] };
      set((state) =>
        withScript(state, scriptId, (s) => ({
          ...s,
          sections: s.sections.map((section) => {
            if (section.id !== sectionId) return section;
            const lines = [...section.lines];
            const at = Math.max(0, Math.min(index, lines.length));
            lines.splice(at, 0, newLine);
            return { ...section, lines };
          })
        }))
      );
      return lineId;
    },

    duplicateLine: (scriptId, lineId) => {
      const newId = uid("line");
      const live = dispatchLiveOp(
        scriptId,
        { op: "duplicateScriptLine", lineId, newLineId: newId },
        { label: "Duplicate line" }
      );
      if (live.handled) {
        return live.result?.ok ? newId : null;
      }
      let created = false;
      set((state) =>
        withScript(state, scriptId, (s) => {
          let done = false;
          const sections = s.sections.map((section) => {
            if (done) return section;
            const idx = section.lines.findIndex((l) => l.id === lineId);
            if (idx < 0) return section;
            const src = section.lines[idx];
            const clone: ScriptLine = {
              id: newId,
              text: src.text,
              speakerId: src.speakerId ?? null,
              direction: src.direction,
              pauseAfterMs: src.pauseAfterMs,
              targetDurationMs: src.targetDurationMs,
              voiceOverride: src.voiceOverride,
              takes: [],
              currentTakeId: null
            };
            const lines = [...section.lines];
            lines.splice(idx + 1, 0, clone);
            done = true;
            created = true;
            return { ...section, lines };
          });
          return done ? { ...s, sections } : s;
        })
      );
      return created ? newId : null;
    },

    splitLine: (scriptId, lineId, before, after) => {
      const newId = uid("line");
      const live = dispatchLiveOp(
        scriptId,
        {
          op: "splitScriptLine",
          lineId,
          before,
          after,
          newLineId: newId
        },
        { label: "Split line" }
      );
      if (live.handled) {
        return live.result?.ok ? newId : null;
      }
      let created = false;
      set((state) =>
        withScript(state, scriptId, (s) => {
          const sections = s.sections.map((section) => {
            const idx = section.lines.findIndex((l) => l.id === lineId);
            if (created || idx < 0) return section;
            const src = section.lines[idx];
            const head: ScriptLine = { ...src, text: before };
            delete head.pauseAfterMs;
            const tail: ScriptLine = {
              id: newId,
              text: after,
              speakerId: src.speakerId ?? null,
              direction: src.direction,
              pauseAfterMs: src.pauseAfterMs,
              voiceOverride: src.voiceOverride,
              takes: [],
              currentTakeId: null
            };
            const lines = [...section.lines];
            lines.splice(idx, 1, head, tail);
            created = true;
            return { ...section, lines };
          });
          return created ? { ...s, sections } : s;
        })
      );
      return created ? newId : null;
    },

    patchLine: (scriptId, lineId, patch) => {
      const keys = Object.keys(patch).sort();
      const groupId = `line:${lineId}:${keys.join(",")}`;
      const liveOp: ScriptOperation =
        keys.length === 1 && keys[0] === "text" && typeof patch.text === "string"
          ? { op: "patchScriptLineText", lineId, text: patch.text }
          : { op: "patchScriptLine", lineId, patch: toLiveLinePatch(patch) };
      if (
        dispatchLiveOp(scriptId, liveOp, {
          groupId,
          label: "Edit line"
        }).handled
      ) {
        return;
      }
      set((state) =>
        withScript(
          state,
          scriptId,
          (s) =>
            mapLine(s, lineId, (line) => {
              const unchanged = keys.every((k) =>
                Object.is(
                  line[k as keyof typeof patch],
                  patch[k as keyof typeof patch]
                )
              );
              return unchanged ? line : { ...line, ...patch };
            }),
          // Fold a run of edits to the same field of the same line (typing) into
          // one undo step.
          { coalesceKey: groupId }
        )
      );
    },

    patchSection: (scriptId, sectionId, patch) => {
      const livePatch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch)) {
        livePatch[k] = v === undefined ? null : v;
      }
      if (
        dispatchLiveOp(
          scriptId,
          { op: "patchScriptSection", sectionId, patch: livePatch },
          { label: "Update section" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) => {
          const sections = s.sections.map((section) =>
            section.id === sectionId ? { ...section, ...patch } : section
          );
          if (sections.every((section, i) => section === s.sections[i])) {
            return null;
          }
          return { ...s, sections };
        })
      );
    },

    removeLine: (scriptId, lineId) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "removeScriptLine", lineId },
          { label: "Remove line" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) => {
          let changed = false;
          const sections = s.sections.map((section) => {
            const lines = section.lines.filter((l) => l.id !== lineId);
            if (lines.length !== section.lines.length) changed = true;
            return lines.length === section.lines.length
              ? section
              : { ...section, lines };
          });
          return changed ? { ...s, sections } : s;
        })
      );
    },

    reorderLines: (scriptId, sectionId, orderedLineIds) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "reorderScriptLines", sectionId, orderedLineIds },
          { label: "Reorder lines" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) => ({
          ...s,
          sections: s.sections.map((section) => {
            if (section.id !== sectionId) return section;
            const byId = new Map(section.lines.map((l) => [l.id, l]));
            const lines = orderedLineIds
              .map((id) => byId.get(id))
              .filter((l): l is ScriptLine => !!l);
            // Keep any lines the order list forgot (defensive).
            for (const line of section.lines)
              if (!orderedLineIds.includes(line.id)) lines.push(line);
            return { ...section, lines };
          })
        }))
      );
    },

    moveLine: (scriptId, lineId, targetSectionId, beforeLineId) => {
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "moveScriptLine",
            lineId,
            targetSectionId,
            beforeLineId
          },
          { label: "Move line" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) => {
          if (lineId === beforeLineId) return s;
          let moved: ScriptLine | undefined;
          const stripped = s.sections.map((section) => {
            const idx = section.lines.findIndex((l) => l.id === lineId);
            if (idx < 0) return section;
            moved = section.lines[idx];
            return {
              ...section,
              lines: section.lines.filter((l) => l.id !== lineId)
            };
          });
          if (!moved) return s;
          const line = moved;
          let inserted = false;
          const sections = stripped.map((section) => {
            if (section.id !== targetSectionId) return section;
            const lines = [...section.lines];
            const at =
              beforeLineId == null
                ? lines.length
                : (() => {
                    const i = lines.findIndex((l) => l.id === beforeLineId);
                    return i < 0 ? lines.length : i;
                  })();
            lines.splice(at, 0, line);
            inserted = true;
            return { ...section, lines };
          });
          return inserted ? { ...s, sections } : s;
        })
      );
    },

    appendTake: (scriptId, lineId, take) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "appendScriptTake", lineId, take },
          { label: "Add take" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) =>
          mapLine(s, lineId, (line) => ({
            ...line,
            takes: [...line.takes, take],
            currentTakeId: take.id
          }))
        )
      );
    },

    setCurrentTake: (scriptId, lineId, takeId) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "setScriptCurrentTake", lineId, takeId },
          { label: "Select take" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) =>
          mapLine(s, lineId, (line) =>
            line.currentTakeId === takeId
              ? line
              : { ...line, currentTakeId: takeId }
          )
        )
      );
    },

    toggleTakeFavorite: (scriptId, lineId, takeId) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "toggleScriptTakeFavorite", lineId, takeId },
          { label: "Toggle favorite take" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) =>
          mapLine(s, lineId, (line) => ({
            ...line,
            takes: line.takes.map((t) =>
              t.id === takeId ? { ...t, favorite: !t.favorite } : t
            )
          }))
        )
      );
    },

    removeTake: (scriptId, lineId, takeId) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "removeScriptTake", lineId, takeId },
          { label: "Remove take" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) =>
          mapLine(s, lineId, (line) => {
            const takes = line.takes.filter((t) => t.id !== takeId);
            if (takes.length === line.takes.length) return line;
            const currentTakeId =
              line.currentTakeId === takeId
                ? (takes[takes.length - 1]?.id ?? null)
                : line.currentTakeId;
            return { ...line, takes, currentTakeId };
          })
        )
      );
    },

    setVoicing: (lineId, voicing) =>
      set((state) => {
        const voicingLineIds = { ...state.voicingLineIds };
        if (voicing) voicingLineIds[lineId] = true;
        else delete voicingLineIds[lineId];
        return { voicingLineIds };
      })
  };
});

// ── Selector hooks ───────────────────────────────────────────────────────────

const EMPTY_CAST: ScriptSpeaker[] = [];
const EMPTY_SECTIONS: ScriptSection[] = [];

/** Reactive multi-value view of a script (shallow-compared). */
export const useScript = (
  id: string
): {
  title: string;
  cast: ScriptSpeaker[];
  sections: ScriptSection[];
  timelineId: string | null;
} =>
  useScriptStore(
    useShallow((state) => {
      const s = state.scripts[id];
      return {
        title: s?.title ?? "",
        cast: s?.cast ?? EMPTY_CAST,
        sections: s?.sections ?? EMPTY_SECTIONS,
        timelineId: s?.timelineId ?? null
      };
    })
  );

/**
 * Reactive cast list for a script. Narrower than {@link useScript}, whose
 * `sections` field changes on every keystroke — a component that only needs the
 * cast subscribes here so typing doesn't re-render it.
 */
export const useScriptCast = (scriptId: string): ScriptSpeaker[] =>
  useScriptStore((state) => state.scripts[scriptId]?.cast ?? EMPTY_CAST);

/** Reactive storyboard back-pointer for a script, or null when unlinked. */
export const useScriptStoryboardLink = (scriptId: string): string | null =>
  useScriptStore((state) => state.scripts[scriptId]?.storyboardId ?? null);

/** Reactive title for a script — see {@link useScriptCast} on why it's narrow. */
export const useScriptTitle = (scriptId: string): string =>
  useScriptStore((state) => state.scripts[scriptId]?.title ?? "");

/**
 * Reactive guided-setup state for a script. Null means the script was written
 * before the flow existed, which every surface reads as "open the editor".
 */
export const useScriptSetup = (scriptId: string): ScriptSetup | null =>
  useScriptStore((state) => state.scripts[scriptId]?.setup ?? null);

/**
 * Reactive pace speed a voicing of this script sends (null for the provider
 * default) — the third argument of {@link lineStatus}.
 */
export const useScriptSpeed = (scriptId: string): number | null =>
  useScriptStore(
    (state) => paceSpeed(state.scripts[scriptId]?.setup?.pace) ?? null
  );

/** Reactive transient voicing flag for a line. */
export const useLineVoicing = (lineId: string): boolean =>
  useScriptStore((state) => !!state.voicingLineIds[lineId]);

/** Reactive "an undo step is available" flag for a script. */
export const useScriptCanUndo = (scriptId: string): boolean =>
  useScriptStore((state) => {
    const session = state.liveSessions[scriptId];
    if (session && !session.isDisposed()) {
      return state.liveHistories[scriptId]?.canUndo ?? false;
    }
    return canUndo(state.history, scriptId);
  });

/** Reactive "a redo step is available" flag for a script. */
export const useScriptCanRedo = (scriptId: string): boolean =>
  useScriptStore((state) => {
    const session = state.liveSessions[scriptId];
    if (session && !session.isDisposed()) {
      return state.liveHistories[scriptId]?.canRedo ?? false;
    }
    return canRedo(state.history, scriptId);
  });

/** Reactive live history summary for a script (falls back to empty when unattached). */
export const useScriptLiveHistory = (
  scriptId: string
): DocumentHistorySummary =>
  useScriptStore(
    (state) => state.liveHistories[scriptId] ?? EMPTY_DOCUMENT_HISTORY_SUMMARY
  );

/**
 * Reactive autosave status for a script. Defaults to `saved` (idle) before the
 * first save cycle so the indicator starts calm rather than alarming.
 */
export const useScriptSaveStatus = (scriptId: string): ScriptSaveStatus =>
  useScriptStore((state) => state.saveStatus[scriptId] ?? "saved");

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
  effectiveVoice: VoiceBinding | null,
  speed?: number | null
): LineStatus => {
  const take = line.takes.find((t) => t.id === line.currentTakeId);
  if (!take) return "draft";
  const textMatches = take.textSnapshot === line.text;
  const voiceMatches =
    JSON.stringify(take.voiceSnapshot ?? null) ===
    JSON.stringify(effectiveVoice);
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
