/**
 * JsScriptStore
 *
 * Singleton Zustand store for the JS script workspace surface, modelled on
 * {@link useScriptStore}: every open script lives in one `scripts` map keyed by
 * its js_scripts row id, so the body, ports and test cases survive tab switches
 * without a provider wrapper.
 *
 * The stored value is the wire document itself (`JsScriptDocument` from
 * `@nodetool-ai/protocol`) plus the row's name — nothing is remodelled, so
 * autosave writes what the store holds and a server load replaces it whole.
 *
 * Usage:
 *   const document = useJsScriptDocument(id);        // reactive document view
 *   useJsScriptStore.getState().setCode(id, "…");    // mutate
 */

import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  type DocumentCheckpointOutcome,
  type DocumentHistorySummary,
  type JsScriptOperation
} from "@nodetool-ai/protocol";
import type { jsScripts } from "@nodetool-ai/protocol/api-schemas";
import type { OptimisticApplyResult } from "@nodetool-ai/document-services/optimistic";
import {
  pushHistory,
  undoHistory,
  redoHistory,
  clearHistory,
  rebaseHistoryForMerge,
  type HistoryMap
} from "../documentHistory";
import { rebaseDocumentSnapshots } from "../documentMerge";
import {
  computeMinimalCodeRangePatch,
  type ExtraDocumentLiveSession,
  type ExtraLiveOpOptions
} from "../extraDocumentLiveSession";
import { isRecord, isString } from "../../utils/typePredicates";
import {
  jsScriptMergeAdapter,
  type JsScriptMergeDoc
} from "./merge";

export type JsScriptDocument = jsScripts.JsScriptDocument;
export type JsScriptPort = jsScripts.JsScriptPort;
export type JsScriptTestCase = jsScripts.JsScriptTestCase;
export type JsScriptPalette = jsScripts.JsScriptPalette;

/** Default and ceiling mirrored from the protocol schema. */
export const JS_SCRIPT_DEFAULT_TIMEOUT_SECONDS = 30;
export const JS_SCRIPT_MAX_TIMEOUT_SECONDS = 1800;

/** What one server run answered with — the run endpoint's response body. */
export interface JsScriptRunOutcome {
  ok: boolean;
  outputs?: Record<string, unknown>;
  streamed?: unknown[];
  logs: string[];
  error?: string;
  duration_ms: number;
}

/** One graded case: the run plus what it failed to match. */
export interface JsScriptTestCaseReport {
  name: string;
  ok: boolean;
  outputs?: Record<string, unknown>;
  streamed?: unknown[];
  logs: string[];
  error?: string;
  mismatches: { output: string; expected: unknown; actual: unknown }[];
}

export interface JsScriptTestReport {
  passed: number;
  failed: number;
  cases: JsScriptTestCaseReport[];
}

/** One open script: the row's name plus the document the editor writes. */
export interface JsScriptEntry {
  id: string;
  name: string;
  document: JsScriptDocument;
  /** Epoch ms of the last mutation; drives the autosave subscriber. */
  updatedAt: number;
}

/** Autosave lifecycle, same states the script editor surfaces. */
export type JsScriptSaveStatus =
  | "saved"
  | "unsaved"
  | "saving"
  | "error"
  | "reloaded";

/** Live document payload stored inside `extras.wasm` for a JS script. */
export type JsScriptLiveDocument = JsScriptDocument & {
  name?: string;
  [key: string]: unknown;
};

/** 500 ms `groupId` coalescing key for code typing bursts. */
export const JS_SCRIPT_CODE_GROUP_ID = "code";

export function jsScriptEntryToLiveDocument(
  entry: JsScriptEntry
): JsScriptLiveDocument {
  return {
    ...entry.document,
    ...(entry.name.length > 0 && { name: entry.name })
  };
}

/** Maximum operations accepted in one atomic `documents.live.applyBatch`. */
export const MAX_JSSCRIPT_BATCH_OPS = 64;

function buildMinimalKeyedOps<T extends { name: string }>(
  prevItems: readonly T[],
  nextItems: readonly T[],
  makeRemove: (name: string) => JsScriptOperation,
  makeUpsert: (item: T, index: number) => JsScriptOperation
): JsScriptOperation[] {
  const ops: JsScriptOperation[] = [];
  const nextNames = new Set(nextItems.map((item) => item.name));
  const working: T[] = [];
  for (const prev of prevItems) {
    if (!nextNames.has(prev.name)) {
      ops.push(makeRemove(prev.name));
    } else {
      working.push(prev);
    }
  }
  for (let i = 0; i < nextItems.length; i += 1) {
    const target = nextItems[i]!;
    const existingIdx = working.findIndex((item) => item.name === target.name);
    if (existingIdx === -1) {
      ops.push(makeUpsert(target, i));
      working.splice(i, 0, target);
    } else if (
      existingIdx !== i ||
      JSON.stringify(working[existingIdx]) !== JSON.stringify(target)
    ) {
      ops.push(makeUpsert(target, i));
      working.splice(existingIdx, 1);
      working.splice(i, 0, target);
    }
  }
  return ops;
}

export function liveDocumentToJsScriptEntry(
  id: string,
  raw: JsScriptLiveDocument | Record<string, unknown>,
  current?: JsScriptEntry
): JsScriptEntry {
  const base = emptyJsScriptDocument();
  const nextDoc: JsScriptDocument = {
    schemaVersion: 1,
    description: isString(raw["description"])
      ? raw["description"]
      : (current?.document.description ?? base.description),
    code: isString(raw["code"])
      ? raw["code"]
      : (current?.document.code ?? base.code),
    inputs: Array.isArray(raw["inputs"])
      ? (raw["inputs"] as JsScriptPort[])
      : (current?.document.inputs ?? base.inputs),
    outputs: Array.isArray(raw["outputs"])
      ? (raw["outputs"] as JsScriptPort[])
      : (current?.document.outputs ?? base.outputs),
    secrets: Array.isArray(raw["secrets"])
      ? (raw["secrets"] as string[])
      : (current?.document.secrets ?? base.secrets),
    timeoutSeconds:
      typeof raw["timeoutSeconds"] === "number"
        ? raw["timeoutSeconds"]
        : (current?.document.timeoutSeconds ?? base.timeoutSeconds),
    tests: Array.isArray(raw["tests"])
      ? (raw["tests"] as JsScriptTestCase[])
      : (current?.document.tests ?? base.tests)
  };
  if (isRecord(raw["palette"]) && isString(raw["palette"]["category"])) {
    nextDoc.palette = { category: raw["palette"]["category"] };
  }
  const name = isString(raw["name"]) ? raw["name"] : "";
  return {
    id,
    name,
    document: nextDoc,
    updatedAt: Date.now()
  };
}

interface JsScriptStoreState {
  scripts: Record<string, JsScriptEntry>;
  /** Server `updatedAt` token per script — the CAS base for the next save. */
  serverRevisions: Record<string, string>;
  saveStatus: Record<string, JsScriptSaveStatus>;
  /** Last run per script — transient, never saved. */
  lastRun: Record<string, JsScriptRunOutcome>;
  /** Last graded test report per script — transient, never saved. */
  lastTest: Record<string, JsScriptTestReport>;
  /** Scripts with a run or test in flight. */
  running: Record<string, true>;
  history: HistoryMap<JsScriptEntry>;
  /** Attached live `extras.wasm` + `OptimisticDocumentSession` controllers per script id. */
  liveSessions: Record<string, ExtraDocumentLiveSession<JsScriptLiveDocument>>;
  liveHistories: Record<string, DocumentHistorySummary>;
  liveRevisions: Record<string, number>;

  attachLiveSession: (
    scriptId: string,
    session: ExtraDocumentLiveSession<JsScriptLiveDocument>
  ) => void;
  detachLiveSession: (scriptId: string) => void;
  applyLiveSnapshot: (
    scriptId: string,
    doc: JsScriptLiveDocument,
    revision?: number
  ) => void;
  setLiveHistory: (scriptId: string, history: DocumentHistorySummary) => void;
  setLiveRevision: (scriptId: string, revision: number) => void;
  applyLiveOp: (
    scriptId: string,
    op: JsScriptOperation,
    options?: ExtraLiveOpOptions
  ) => OptimisticApplyResult | null;
  applyLiveBatch: (
    scriptId: string,
    ops: readonly JsScriptOperation[],
    options?: ExtraLiveOpOptions
  ) => OptimisticApplyResult | null;
  checkpoint: (
    scriptId: string,
    options?: {
      readonly name?: string;
      readonly saveType?: "autosave" | "manual" | "checkpoint";
    }
  ) => Promise<DocumentCheckpointOutcome | null>;

  undo: (scriptId: string) => void;
  redo: (scriptId: string) => void;

  setServerRevision: (scriptId: string, revision: string | null) => void;
  setSaveStatus: (scriptId: string, status: JsScriptSaveStatus) => void;
  ensureScript: (id: string) => void;
  loadScript: (
    id: string,
    entry: Omit<JsScriptEntry, "id" | "updatedAt">,
    options?: { checkpoint?: boolean }
  ) => void;
  /**
   * Apply a document merged with an external change. Stamps `updatedAt` so
   * autosave picks the result up, and records no undo checkpoint: an external
   * change never enters the undo stack (ADR 0001).
   */
  applyMerged: (id: string, entry: JsScriptEntry) => void;
  removeScript: (id: string) => void;
  getScript: (id: string) => JsScriptEntry | undefined;

  setName: (scriptId: string, name: string) => void;
  setDescription: (scriptId: string, description: string) => void;
  setCode: (scriptId: string, code: string) => void;
  setPorts: (
    scriptId: string,
    ports: { inputs?: JsScriptPort[]; outputs?: JsScriptPort[] }
  ) => void;
  setSecrets: (scriptId: string, secrets: string[]) => void;
  setTimeoutSeconds: (scriptId: string, timeoutSeconds: number) => void;
  setTests: (scriptId: string, tests: JsScriptTestCase[]) => void;
  /** Expose the script in the node menu, or (with null) stop exposing it. */
  setPalette: (scriptId: string, palette: JsScriptPalette | null) => void;

  setLastRun: (scriptId: string, outcome: JsScriptRunOutcome | null) => void;
  setLastTest: (scriptId: string, report: JsScriptTestReport | null) => void;
  setRunning: (scriptId: string, running: boolean) => void;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

export const emptyJsScriptDocument = (): JsScriptDocument => ({
  schemaVersion: 1,
  description: "",
  code: "",
  inputs: [],
  outputs: [],
  secrets: [],
  timeoutSeconds: JS_SCRIPT_DEFAULT_TIMEOUT_SECONDS,
  tests: []
});

const emptyEntry = (id: string): JsScriptEntry => ({
  id,
  name: "",
  document: emptyJsScriptDocument(),
  updatedAt: Date.now()
});

/** See {@link withScript}: `false` skips the undo checkpoint. */
type Track = false | { coalesceKey?: string };

/**
 * Apply `mutate` to the entry with `scriptId`. Returns the SAME state when the
 * script is absent or `mutate` returns the entry unchanged, so no-op edits do
 * not churn subscribers (the autosave subscriber keys off identity).
 */
const withScript = (
  state: JsScriptStoreState,
  scriptId: string,
  mutate: (entry: JsScriptEntry) => JsScriptEntry,
  track: Track = {}
): Partial<JsScriptStoreState> | JsScriptStoreState => {
  const entry = state.scripts[scriptId];
  if (!entry) return state;
  const next = mutate(entry);
  if (next === entry) return state;
  const now = Date.now();
  const patch: Partial<JsScriptStoreState> = {
    scripts: { ...state.scripts, [scriptId]: { ...next, updatedAt: now } }
  };
  const liveSession = state.liveSessions[scriptId];
  if (track !== false && (!liveSession || liveSession.isDisposed())) {
    patch.history = pushHistory(
      state.history,
      scriptId,
      entry,
      track.coalesceKey ?? null,
      now
    );
  }
  return patch;
};

/** Patch the document, keeping the entry identity on a no-op. */
const withDocument = (
  entry: JsScriptEntry,
  patch: Partial<JsScriptDocument>
): JsScriptEntry => {
  const keys = Object.keys(patch) as (keyof JsScriptDocument)[];
  const unchanged = keys.every((key) =>
    Object.is(entry.document[key], patch[key])
  );
  return unchanged
    ? entry
    : { ...entry, document: { ...entry.document, ...patch } };
};

// ── Store ────────────────────────────────────────────────────────────────────

export const useJsScriptStore = create<JsScriptStoreState>((set, get) => {
  const getActiveSession = (
    scriptId: string
  ): ExtraDocumentLiveSession<JsScriptLiveDocument> | null => {
    const session = get().liveSessions[scriptId];
    return session && !session.isDisposed() ? session : null;
  };

  const dispatchLiveOp = (
    scriptId: string,
    op: JsScriptOperation,
    options?: ExtraLiveOpOptions
  ): boolean => {
    const session = getActiveSession(scriptId);
    if (!session) {
      return false;
    }
    const wasReady = session.isReady();
    const res = session.applyOp(op, options);
    if (wasReady) {
      if (res && !res.ok) {
        set((state) => ({
          saveStatus: { ...state.saveStatus, [scriptId]: "error" }
        }));
        return true;
      }
      const nextDoc = session.getOptimisticDoc();
      if (nextDoc) {
        set((state) => ({
          scripts: {
            ...state.scripts,
            [scriptId]: liveDocumentToJsScriptEntry(
              scriptId,
              nextDoc,
              state.scripts[scriptId]
            )
          }
        }));
      }
      return true;
    }
    return false;
  };

  const dispatchLiveBatch = (
    scriptId: string,
    ops: readonly JsScriptOperation[],
    options?: ExtraLiveOpOptions
  ): boolean => {
    const session = getActiveSession(scriptId);
    if (!session || ops.length === 0) {
      return false;
    }
    if (ops.length > MAX_JSSCRIPT_BATCH_OPS) {
      set((state) => ({
        saveStatus: { ...state.saveStatus, [scriptId]: "error" }
      }));
      return true;
    }
    const wasReady = session.isReady();
    const res = session.applyBatch(ops, options);
    if (wasReady) {
      if (res && !res.ok) {
        set((state) => ({
          saveStatus: { ...state.saveStatus, [scriptId]: "error" }
        }));
        return true;
      }
      const nextDoc = session.getOptimisticDoc();
      if (nextDoc) {
        set((state) => ({
          scripts: {
            ...state.scripts,
            [scriptId]: liveDocumentToJsScriptEntry(
              scriptId,
              nextDoc,
              state.scripts[scriptId]
            )
          }
        }));
      }
      return true;
    }
    return false;
  };

  return {
    scripts: {},
    serverRevisions: {},
    saveStatus: {},
    lastRun: {},
    lastTest: {},
    running: {},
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

    applyLiveSnapshot: (scriptId, doc, revision) =>
      set((state) => ({
        scripts: {
          ...state.scripts,
          [scriptId]: liveDocumentToJsScriptEntry(
            scriptId,
            doc,
            state.scripts[scriptId]
          )
        },
        ...(revision !== undefined && {
          liveRevisions: { ...state.liveRevisions, [scriptId]: revision }
        })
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
      const res = session.applyOp(op, options);
      if (res && !res.ok) {
        set((state) => ({
          saveStatus: { ...state.saveStatus, [scriptId]: "error" }
        }));
        return res;
      }
      const nextDoc = session.getOptimisticDoc();
      if (nextDoc) {
        set((state) => ({
          scripts: {
            ...state.scripts,
            [scriptId]: liveDocumentToJsScriptEntry(
              scriptId,
              nextDoc,
              state.scripts[scriptId]
            )
          }
        }));
      }
      return res;
    },

    applyLiveBatch: (scriptId, ops, options) => {
      const session = getActiveSession(scriptId);
      if (!session) {
        return null;
      }
      const res = session.applyBatch(ops, options);
      if (res && !res.ok) {
        set((state) => ({
          saveStatus: { ...state.saveStatus, [scriptId]: "error" }
        }));
        return res;
      }
      const nextDoc = session.getOptimisticDoc();
      if (nextDoc) {
        set((state) => ({
          scripts: {
            ...state.scripts,
            [scriptId]: liveDocumentToJsScriptEntry(
              scriptId,
              nextDoc,
              state.scripts[scriptId]
            )
          }
        }));
      }
      return res;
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
        const nextDoc = session.getOptimisticDoc();
        if (nextDoc) {
          set((state) => ({
            scripts: {
              ...state.scripts,
              [scriptId]: liveDocumentToJsScriptEntry(
                scriptId,
                nextDoc,
                state.scripts[scriptId]
              )
            }
          }));
        }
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
            [scriptId]: { ...result.restored, updatedAt: Date.now() }
          },
          history: result.history
        };
      });
    },

    redo: (scriptId) => {
      const session = getActiveSession(scriptId);
      if (session) {
        session.redo();
        const nextDoc = session.getOptimisticDoc();
        if (nextDoc) {
          set((state) => ({
            scripts: {
              ...state.scripts,
              [scriptId]: liveDocumentToJsScriptEntry(
                scriptId,
                nextDoc,
                state.scripts[scriptId]
              )
            }
          }));
        }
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
            [scriptId]: { ...result.restored, updatedAt: Date.now() }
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
        : { scripts: { ...state.scripts, [id]: emptyEntry(id) } }
    ),

  loadScript: (id, entry, options) => {
    const next: JsScriptEntry = { ...entry, id, updatedAt: Date.now() };
    const session = getActiveSession(id);
    if (session) {
      if (options?.checkpoint) {
        const replaceOp: JsScriptOperation = {
          op: "replaceJsScript",
          document: jsScriptEntryToLiveDocument(next)
        };
        if (session.isReady()) {
          dispatchLiveOp(id, replaceOp, { label: "Restore script" });
          return;
        }
        session.applyOp(replaceOp, { label: "Restore script" });
        set((state) => ({
          scripts: { ...state.scripts, [id]: next }
        }));
        return;
      }
      if (session.isReady()) {
        void session.reconcile();
        return;
      }
    }
    set((state) => {
      const prev = state.scripts[id];
      const patch: Partial<JsScriptStoreState> = {
        scripts: { ...state.scripts, [id]: next }
      };
      if (options?.checkpoint && prev) {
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

  applyMerged: (id, entry) =>
    set((state) => {
      const previous = state.scripts[id];
      const toMergeDoc = (value: JsScriptEntry): JsScriptMergeDoc => ({
        ...value.document,
        name: value.name
      });
      const rebasedHistory = previous
        ? rebaseHistoryForMerge(state.history, id, (checkpoint) => {
            const [rebased] = rebaseDocumentSnapshots(
              [toMergeDoc(checkpoint)],
              toMergeDoc(previous),
              toMergeDoc(entry),
              jsScriptMergeAdapter
            );
            const { name, ...document } = rebased;
            return {
              ...checkpoint,
              name,
              // The merge adapter operates on the parsed protocol document;
              // dropping its temporary `name` field restores that shape.
              document: document as unknown as JsScriptDocument
            };
          })
        : state.history;
      return {
        scripts: {
          ...state.scripts,
          [id]: { ...entry, id, updatedAt: Date.now() }
        },
        history: rebasedHistory
      };
    }),

  removeScript: (id) => {
    const existingSession = get().liveSessions[id];
    if (existingSession) {
      existingSession.dispose();
    }
    set((state) => {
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
      const lastRun = { ...state.lastRun };
      delete lastRun[id];
      const lastTest = { ...state.lastTest };
      delete lastTest[id];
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
        lastRun,
        lastTest,
        liveSessions,
        liveHistories,
        liveRevisions,
        history: clearHistory(state.history, id)
      };
    });
  },

  getScript: (id) => get().scripts[id],

  setName: (scriptId, name) => {
    const entry = get().scripts[scriptId];
    if (!entry || entry.name === name) return;
    if (
      dispatchLiveOp(
        scriptId,
        { op: "setJsScriptMeta", name },
        { label: "Rename script", groupId: "name" }
      )
    ) {
      return;
    }
    set((state) =>
      withScript(
        state,
        scriptId,
        (current) => (current.name === name ? current : { ...current, name }),
        { coalesceKey: "name" }
      )
    );
  },

  setDescription: (scriptId, description) => {
    const entry = get().scripts[scriptId];
    if (!entry || entry.document.description === description) return;
    if (
      dispatchLiveOp(
        scriptId,
        { op: "setDescription", description },
        { label: "Edit description", groupId: "description" }
      )
    ) {
      return;
    }
    set((state) =>
      withScript(
        state,
        scriptId,
        (current) => withDocument(current, { description }),
        { coalesceKey: "description" }
      )
    );
  },

  setCode: (scriptId, code) => {
    const entry = get().scripts[scriptId];
    if (!entry || entry.document.code === code) return;
    const rangePatch = computeMinimalCodeRangePatch(entry.document.code, code);
    if (!rangePatch) return;
    if (
      dispatchLiveOp(
        scriptId,
        {
          op: "patchCodeRange",
          startOffset: rangePatch.startOffset,
          endOffset: rangePatch.endOffset,
          insertText: rangePatch.insertText
        },
        { label: "Edit code", groupId: JS_SCRIPT_CODE_GROUP_ID }
      )
    ) {
      return;
    }
    set((state) =>
      withScript(state, scriptId, (current) => withDocument(current, { code }), {
        coalesceKey: JS_SCRIPT_CODE_GROUP_ID
      })
    );
  },

  setPorts: (scriptId, ports) => {
    const entry = get().scripts[scriptId];
    if (!entry) return;
    const session = getActiveSession(scriptId);
    if (session) {
      const ops: JsScriptOperation[] = [];
      if (ports.inputs) {
        ops.push(
          ...buildMinimalKeyedOps(
            entry.document.inputs,
            ports.inputs,
            (name) => ({ op: "removeInputPort", name }),
            (port, index) => ({ op: "upsertInputPort", port, index })
          )
        );
      }
      if (ports.outputs) {
        ops.push(
          ...buildMinimalKeyedOps(
            entry.document.outputs,
            ports.outputs,
            (name) => ({ op: "removeOutputPort", name }),
            (port, index) => ({ op: "upsertOutputPort", port, index })
          )
        );
      }
      if (ops.length === 0) return;
      if (ops.length > MAX_JSSCRIPT_BATCH_OPS) {
        const nextEntry: JsScriptEntry = {
          ...entry,
          document: {
            ...entry.document,
            ...(ports.inputs !== undefined && { inputs: ports.inputs }),
            ...(ports.outputs !== undefined && { outputs: ports.outputs })
          }
        };
        if (
          dispatchLiveOp(
            scriptId,
            {
              op: "replaceJsScript",
              document: jsScriptEntryToLiveDocument(nextEntry)
            },
            { label: "Update ports" }
          )
        ) {
          return;
        }
      } else if (dispatchLiveBatch(scriptId, ops, { label: "Update ports" })) {
        return;
      }
    }
    set((state) =>
      withScript(state, scriptId, (current) => {
        const patch: Partial<JsScriptDocument> = {};
        if (ports.inputs) patch.inputs = ports.inputs;
        if (ports.outputs) patch.outputs = ports.outputs;
        return withDocument(current, patch);
      })
    );
  },

  setSecrets: (scriptId, secrets) => {
    const entry = get().scripts[scriptId];
    if (!entry) return;
    if (
      dispatchLiveOp(
        scriptId,
        { op: "setSecrets", secrets },
        { label: "Update secrets" }
      )
    ) {
      return;
    }
    set((state) =>
      withScript(state, scriptId, (current) =>
        withDocument(current, { secrets })
      )
    );
  },

  setTimeoutSeconds: (scriptId, timeoutSeconds) => {
    const entry = get().scripts[scriptId];
    if (!entry) return;
    const clamped = Math.min(
      JS_SCRIPT_MAX_TIMEOUT_SECONDS,
      Math.max(1, Math.round(timeoutSeconds))
    );
    if (entry.document.timeoutSeconds === clamped) return;
    if (
      dispatchLiveOp(
        scriptId,
        { op: "setTimeoutSeconds", timeoutSeconds: clamped },
        { label: "Set timeout", groupId: "timeout" }
      )
    ) {
      return;
    }
    set((state) =>
      withScript(
        state,
        scriptId,
        (current) => withDocument(current, { timeoutSeconds: clamped }),
        { coalesceKey: "timeout" }
      )
    );
  },

  setTests: (scriptId, tests) => {
    const entry = get().scripts[scriptId];
    if (!entry) return;
    const session = getActiveSession(scriptId);
    if (session) {
      const ops = buildMinimalKeyedOps(
        entry.document.tests,
        tests,
        (name) => ({ op: "removeTestCase", name }),
        (test, index) => ({ op: "upsertTestCase", test, index })
      );
      if (ops.length === 0) return;
      if (ops.length > MAX_JSSCRIPT_BATCH_OPS) {
        const nextEntry: JsScriptEntry = {
          ...entry,
          document: { ...entry.document, tests }
        };
        if (
          dispatchLiveOp(
            scriptId,
            {
              op: "replaceJsScript",
              document: jsScriptEntryToLiveDocument(nextEntry)
            },
            { label: "Update tests" }
          )
        ) {
          return;
        }
      } else if (dispatchLiveBatch(scriptId, ops, { label: "Update tests" })) {
        return;
      }
    }
    set((state) =>
      withScript(state, scriptId, (current) => withDocument(current, { tests }))
    );
  },

  setPalette: (scriptId, palette) => {
    const entry = get().scripts[scriptId];
    if (!entry) return;
    if (palette === null && entry.document.palette === undefined) return;
    if (
      palette !== null &&
      entry.document.palette?.category === palette.category
    ) {
      return;
    }
    if (
      dispatchLiveOp(
        scriptId,
        { op: "setPalette", palette },
        { label: "Update palette", groupId: "palette" }
      )
    ) {
      return;
    }
    set((state) =>
      withScript(
        state,
        scriptId,
        (current) => {
          if (palette === null) {
            if (current.document.palette === undefined) return current;
            const document = { ...current.document };
            delete document.palette;
            return { ...current, document };
          }
          return current.document.palette?.category === palette.category
            ? current
            : { ...current, document: { ...current.document, palette } };
        },
        { coalesceKey: "palette" }
      )
    );
  },

  setLastRun: (scriptId, outcome) =>
    set((state) => {
      const lastRun = { ...state.lastRun };
      if (outcome === null) delete lastRun[scriptId];
      else lastRun[scriptId] = outcome;
      return { lastRun };
    }),

  setLastTest: (scriptId, report) =>
    set((state) => {
      const lastTest = { ...state.lastTest };
      if (report === null) delete lastTest[scriptId];
      else lastTest[scriptId] = report;
      return { lastTest };
    }),

  setRunning: (scriptId, running) =>
    set((state) => {
      const next = { ...state.running };
      if (running) next[scriptId] = true;
      else delete next[scriptId];
      return { running: next };
    })
  };
});

// ── Selector hooks ───────────────────────────────────────────────────────────

const EMPTY_DOCUMENT = emptyJsScriptDocument();
const EMPTY_PORTS: JsScriptPort[] = [];
const EMPTY_TESTS: JsScriptTestCase[] = [];

/** Reactive document for a script (the empty document before it loads). */
export const useJsScriptDocument = (id: string): JsScriptDocument =>
  useJsScriptStore((state) => state.scripts[id]?.document ?? EMPTY_DOCUMENT);

/** Reactive name — narrow, so typing in the body does not re-render the header. */
export const useJsScriptName = (id: string): string =>
  useJsScriptStore((state) => state.scripts[id]?.name ?? "");

/** Reactive body. */
export const useJsScriptCode = (id: string): string =>
  useJsScriptStore((state) => state.scripts[id]?.document.code ?? "");

/** Reactive declared ports (shallow-compared). */
export const useJsScriptPorts = (
  id: string
): { inputs: JsScriptPort[]; outputs: JsScriptPort[] } =>
  useJsScriptStore(
    useShallow((state) => ({
      inputs: state.scripts[id]?.document.inputs ?? EMPTY_PORTS,
      outputs: state.scripts[id]?.document.outputs ?? EMPTY_PORTS
    }))
  );

/** Reactive saved test cases. */
export const useJsScriptTests = (id: string): JsScriptTestCase[] =>
  useJsScriptStore((state) => state.scripts[id]?.document.tests ?? EMPTY_TESTS);

export const useJsScriptSaveStatus = (id: string): JsScriptSaveStatus =>
  useJsScriptStore((state) => state.saveStatus[id] ?? "saved");

export const useJsScriptLastRun = (id: string): JsScriptRunOutcome | null =>
  useJsScriptStore((state) => state.lastRun[id] ?? null);

export const useJsScriptLastTest = (id: string): JsScriptTestReport | null =>
  useJsScriptStore((state) => state.lastTest[id] ?? null);

export const useJsScriptRunning = (id: string): boolean =>
  useJsScriptStore((state) => state.running[id] === true);

export const useJsScriptLiveHistory = (id: string): DocumentHistorySummary =>
  useJsScriptStore(
    (state) => state.liveHistories[id] ?? EMPTY_DOCUMENT_HISTORY_SUMMARY
  );

export const useJsScriptLiveRevision = (id: string): number =>
  useJsScriptStore((state) => state.liveRevisions[id] ?? 0);
