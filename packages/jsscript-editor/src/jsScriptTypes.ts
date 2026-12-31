import type { StoreApi, UseBoundStore } from "zustand";
import type { ConflictStore } from "@nodetool-ai/editor-kit/conflicts";
import type {
  DocumentCheckpointOutcome,
  DocumentHistorySummary,
  JsScriptOperation
} from "@nodetool-ai/protocol";
import type { jsScripts } from "@nodetool-ai/protocol/api-schemas";
import type { OptimisticApplyResult } from "@nodetool-ai/document-client";
import {
  pushHistory,
  type HistoryMap
} from "@nodetool-ai/editor-kit/documentHistory";
import type {
  ExtraDocumentLiveSession,
  ExtraLiveOpOptions
} from "@nodetool-ai/editor-kit/extras";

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

/** Maximum operations accepted in one atomic `documents.live.applyBatch`. */
export const MAX_JSSCRIPT_BATCH_OPS = 64;

export interface JsScriptStoreState {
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
  detachLiveSession: (scriptId: string, options?: { drain: boolean }) => void;
  readOnly: boolean;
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

export type JsScriptStore = UseBoundStore<StoreApi<JsScriptStoreState>>;

export type JsScriptSaveResult =
  | { ok: true; updatedAt: string | null }
  | { ok: false; error: string };

export interface JsScriptInstance {
  readonly store: JsScriptStore;
  readonly conflicts: ConflictStore;
  readonly editingInstance: string;
  flush(): Promise<JsScriptSaveResult>;
  connect(flush: () => Promise<JsScriptSaveResult>): () => void;
}

export type JsScriptStoreSet = StoreApi<JsScriptStoreState>["setState"];
export type JsScriptStoreGet = StoreApi<JsScriptStoreState>["getState"];

export interface JsScriptLiveDispatch {
  getActiveSession: (
    scriptId: string
  ) => ExtraDocumentLiveSession<JsScriptLiveDocument> | null;
  dispatchLiveOp: (
    scriptId: string,
    op: JsScriptOperation,
    options?: ExtraLiveOpOptions
  ) => boolean;
  dispatchLiveBatch: (
    scriptId: string,
    ops: readonly JsScriptOperation[],
    options?: ExtraLiveOpOptions
  ) => boolean;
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

export const emptyJsScriptEntry = (id: string): JsScriptEntry => ({
  id,
  name: "",
  document: emptyJsScriptDocument(),
  updatedAt: Date.now()
});

/** See {@link withJsScript}: `false` skips the undo checkpoint. */
export type JsScriptTrack = false | { coalesceKey?: string };

/**
 * Apply `mutate` to the entry with `scriptId`. Returns the SAME state when the
 * script is absent or `mutate` returns the entry unchanged, so no-op edits do
 * not churn subscribers (the autosave subscriber keys off identity).
 */
export const withJsScript = (
  state: JsScriptStoreState,
  scriptId: string,
  mutate: (entry: JsScriptEntry) => JsScriptEntry,
  track: JsScriptTrack = {}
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
export const withJsDocument = (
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
