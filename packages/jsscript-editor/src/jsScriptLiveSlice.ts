import type { JsScriptOperation } from "@nodetool-ai/protocol";
import {
  clearHistory,
  pushHistory,
  rebaseHistoryForMerge,
  redoHistory,
  undoHistory
} from "@nodetool-ai/editor-kit/documentHistory";
import { rebaseDocumentSnapshots } from "@nodetool-ai/editor-kit/documentMerge";
import type {
  ExtraDocumentLiveSession,
  ExtraLiveOpOptions
} from "@nodetool-ai/editor-kit/extras";
import { jsScriptMergeAdapter, type JsScriptMergeDoc } from "./merge.js";
import {
  MAX_JSSCRIPT_BATCH_OPS,
  emptyJsScriptEntry,
  type JsScriptEntry,
  type JsScriptLiveDispatch,
  type JsScriptLiveDocument,
  type JsScriptStoreGet,
  type JsScriptStoreSet,
  type JsScriptStoreState
} from "./jsScriptTypes.js";
import {
  jsScriptEntryToLiveDocument,
  liveDocumentToJsScriptEntry
} from "./jsScriptLiveCodec.js";

export function createJsScriptLiveDispatch(
  set: JsScriptStoreSet,
  get: JsScriptStoreGet
): JsScriptLiveDispatch {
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

  return { getActiveSession, dispatchLiveOp, dispatchLiveBatch };
}

type JsScriptLiveSliceKeys =
  | "attachLiveSession"
  | "detachLiveSession"
  | "applyLiveSnapshot"
  | "setLiveHistory"
  | "setLiveRevision"
  | "applyLiveOp"
  | "applyLiveBatch"
  | "checkpoint"
  | "undo"
  | "redo"
  | "setServerRevision"
  | "setSaveStatus"
  | "ensureScript"
  | "loadScript"
  | "applyMerged"
  | "removeScript"
  | "getScript";

export function createJsScriptLiveSlice(
  set: JsScriptStoreSet,
  get: JsScriptStoreGet,
  live: JsScriptLiveDispatch
): Pick<JsScriptStoreState, JsScriptLiveSliceKeys> {
  const { getActiveSession, dispatchLiveOp } = live;

  return {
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

    detachLiveSession: (scriptId, options) => {
      const current = get().liveSessions[scriptId];
      if (current && !options?.drain) {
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
      if (get().readOnly) {
        return null;
      }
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
      if (get().readOnly) {
        return null;
      }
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
      if (get().readOnly) {
        return null;
      }
      const session = getActiveSession(scriptId);
      if (!session) {
        return null;
      }
      return session.checkpoint(options);
    },

    undo: (scriptId) => {
      if (get().readOnly) {
        return;
      }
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
      if (get().readOnly) {
        return;
      }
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
          : { scripts: { ...state.scripts, [id]: emptyJsScriptEntry(id) } }
      ),

    loadScript: (id, entry, options) => {
      if (get().readOnly && options?.checkpoint) {
        return;
      }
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
          patch.history = pushHistory(state.history, id, prev, null, Date.now());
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
                document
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
        const running = { ...state.running };
        delete running[id];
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
          running,
          liveSessions,
          liveHistories,
          liveRevisions,
          history: clearHistory(state.history, id)
        };
      });
    },

    getScript: (id) => get().scripts[id]
  };
}
