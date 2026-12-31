import type { ScriptOperation } from "@nodetool-ai/protocol";
import type { OptimisticApplyResult } from "@nodetool-ai/document-client";
import {
  clearHistory,
  pushHistory,
  rebaseHistoryForMerge,
  redoHistory,
  undoHistory
} from "@nodetool-ai/editor-kit/documentHistory";
import { rebaseDocumentSnapshots } from "@nodetool-ai/editor-kit/documentMerge";
import { scriptMergeAdapter, type ScriptMergeDoc } from "./merge.js";
import {
  applyScriptDeltaToDraft,
  liveDocumentToScriptDraft,
  scriptDraftToLiveDocument,
  type ScriptLiveOpOptions,
  type ScriptLiveSession
} from "./scriptLiveSession.js";
import type { ScriptDraft } from "./scriptTypes.js";
import {
  emptyScript,
  keepUntracked,
  type ScriptLiveDispatch,
  type ScriptStoreGet,
  type ScriptStoreSet,
  type ScriptStoreState
} from "./scriptStoreTypes.js";

export function createScriptLiveDispatch(
  get: ScriptStoreGet
): ScriptLiveDispatch {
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

  return { getActiveSession, dispatchLiveOp };
}

type ScriptLiveSliceKeys =
  | "attachLiveSession"
  | "detachLiveSession"
  | "applyLiveDelta"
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

export function createScriptLiveSlice(
  set: ScriptStoreSet,
  get: ScriptStoreGet,
  live: ScriptLiveDispatch
): Pick<ScriptStoreState, ScriptLiveSliceKeys> {
  const { getActiveSession } = live;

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
          patch.history = pushHistory(state.history, id, prev, null, Date.now());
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

    getScript: (id) => get().scripts[id]
  };
}
