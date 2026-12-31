import type {
  ClipVersion,
  Shot,
  StoryboardOperation
} from "@nodetool-ai/protocol";
import { boardEntityIdsWithShots } from "@nodetool-ai/protocol";
import type { OptimisticApplyResult } from "@nodetool-ai/document-client";
import {
  clearHistory,
  pushHistory,
  rebaseHistoryForMerge,
  redoHistory,
  undoHistory
} from "@nodetool-ai/editor-kit/documentHistory";
import { rebaseDocumentSnapshots } from "@nodetool-ai/editor-kit/documentMerge";
import { storyboardMergeAdapter } from "./merge.js";
import {
  sanitizeOneTakeDirection,
  sanitizeSceneClipDirection,
  sanitizeScreenplayModelRefs,
  sanitizeShotModelRefs,
  sanitizeShotsModelRefs
} from "./shotModelRef.js";
import {
  applyStoryboardDeltaToBoard,
  liveDocumentToStoryboardBoard,
  type StoryboardLiveOpOptions,
  type StoryboardLiveSession
} from "./storyboardLiveSession.js";
import {
  inferLegacyCovers,
  isLegacyUnselectedClip,
  renumberShots,
  withLiveTransient
} from "./storyboardShotHelpers.js";
import type {
  StoryboardLiveDispatch,
  StoryboardSliceContext,
  StoryboardStoreGet,
  StoryboardStoreState
} from "./storyboardStoreTypes.js";
import {
  emptyBoard,
  sameMediaRef,
  type StoryboardBoard
} from "./storyboardTypes.js";

export type StoryboardLiveSlice = Pick<
  StoryboardStoreState,
  | "boards"
  | "serverRevisions"
  | "history"
  | "liveSessions"
  | "liveHistories"
  | "liveRevisions"
  | "attachLiveSession"
  | "detachLiveSession"
  | "applyLiveDelta"
  | "applyLiveSnapshot"
  | "setLiveHistory"
  | "setLiveRevision"
  | "applyLiveOp"
  | "applyLiveBatch"
  | "checkpoint"
  | "setServerRevision"
  | "undo"
  | "redo"
  | "loadBoard"
  | "ensureBoard"
  | "applyMerged"
  | "removeBoard"
  | "getBoard"
>;

export function createStoryboardLiveDispatch(
  get: StoryboardStoreGet
): StoryboardLiveDispatch {
  const getActiveSession = (boardId: string): StoryboardLiveSession | null => {
    const session = get().liveSessions[boardId];
    return session && !session.isDisposed() ? session : null;
  };

  const dispatchLiveOp = (
    boardId: string,
    op: StoryboardOperation,
    options?: StoryboardLiveOpOptions
  ): { handled: boolean; result: OptimisticApplyResult | null } => {
    const session = getActiveSession(boardId);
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

export function createStoryboardLiveSlice({
  set,
  get,
  getActiveSession,
  snapshots
}: StoryboardSliceContext): StoryboardLiveSlice {
  return {
    boards: {},
    serverRevisions: {},
    history: {},
    liveSessions: {},
    liveHistories: {},
    liveRevisions: {},

    attachLiveSession: (boardId, session) => {
      const prev = get().liveSessions[boardId];
      if (prev && prev !== session) {
        prev.dispose();
      }
      set((state) => ({
        liveSessions: { ...state.liveSessions, [boardId]: session },
        liveHistories: {
          ...state.liveHistories,
          [boardId]: session.getHistorySummary()
        },
        liveRevisions: {
          ...state.liveRevisions,
          [boardId]: session.getConfirmedRevision()
        },
        history: clearHistory(state.history, boardId)
      }));
      void session.ready.catch(() => {
        if (get().liveSessions[boardId] === session) {
          get().detachLiveSession(boardId);
        }
      });
    },

    detachLiveSession: (boardId) => {
      const current = get().liveSessions[boardId];
      if (current) {
        current.dispose();
      }
      set((state) => {
        if (
          !(boardId in state.liveSessions) &&
          !(boardId in state.liveHistories) &&
          !(boardId in state.liveRevisions)
        ) {
          return state;
        }
        const liveSessions = { ...state.liveSessions };
        delete liveSessions[boardId];
        const liveHistories = { ...state.liveHistories };
        delete liveHistories[boardId];
        const liveRevisions = { ...state.liveRevisions };
        delete liveRevisions[boardId];
        return { liveSessions, liveHistories, liveRevisions };
      });
    },

    applyLiveDelta: (boardId, delta) =>
      set((state) => {
        const current = state.boards[boardId];
        if (!current) {
          return state;
        }
        return {
          boards: {
            ...state.boards,
            [boardId]: applyStoryboardDeltaToBoard(current, delta)
          }
        };
      }),

    applyLiveSnapshot: (boardId, doc, revision) =>
      set((state) => ({
        boards: {
          ...state.boards,
          [boardId]: liveDocumentToStoryboardBoard(
            boardId,
            doc,
            state.boards[boardId]
          )
        },
        liveRevisions: { ...state.liveRevisions, [boardId]: revision }
      })),

    setLiveHistory: (boardId, history) =>
      set((state) => ({
        liveHistories: { ...state.liveHistories, [boardId]: history }
      })),

    setLiveRevision: (boardId, revision) =>
      set((state) =>
        state.liveRevisions[boardId] === revision
          ? state
          : {
              liveRevisions: { ...state.liveRevisions, [boardId]: revision }
            }
      ),

    applyLiveOp: (boardId, op, options) => {
      const session = getActiveSession(boardId);
      if (!session) {
        return null;
      }
      return session.applyOp(op, options);
    },

    applyLiveBatch: (boardId, ops, options) => {
      const session = getActiveSession(boardId);
      if (!session) {
        return null;
      }
      return session.applyBatch(ops, options);
    },

    checkpoint: async (boardId, options) => {
      const session = getActiveSession(boardId);
      if (!session) {
        return null;
      }
      return session.checkpoint(options);
    },

    undo: (boardId) => {
      const session = getActiveSession(boardId);
      if (session) {
        session.undo();
        return;
      }
      set((state) => {
        const current = state.boards[boardId];
        if (!current) return state;
        const result = undoHistory(state.history, boardId, current);
        if (!result) return state;
        return {
          boards: {
            ...state.boards,
            [boardId]: withLiveTransient(result.restored, current, "undo")
          },
          history: result.history
        };
      });
    },

    redo: (boardId) => {
      const session = getActiveSession(boardId);
      if (session) {
        session.redo();
        return;
      }
      set((state) => {
        const current = state.boards[boardId];
        if (!current) return state;
        const result = redoHistory(state.history, boardId, current);
        if (!result) return state;
        return {
          boards: {
            ...state.boards,
            [boardId]: withLiveTransient(result.restored, current, "redo")
          },
          history: result.history
        };
      });
    },

    setServerRevision: (boardId, revision, acknowledgedBoard) => {
      set((state) => {
        const serverRevisions = { ...state.serverRevisions };
        if (revision === null) {
          delete serverRevisions[boardId];
        } else {
          serverRevisions[boardId] = revision;
        }
        return { serverRevisions };
      });
      if (revision !== null && acknowledgedBoard) {
        snapshots?.set(boardId, revision, acknowledgedBoard);
      } else {
        snapshots?.clear(boardId);
      }
    },

    loadBoard: (id, board, options) => {
      const prev = get().boards[id];
      const merged = { ...emptyBoard(id), ...board };
      const next: StoryboardBoard = {
        ...merged,
        id,
        screenplay: merged.screenplay
          ? sanitizeScreenplayModelRefs(merged.screenplay)
          : null,
        entityIds: [...boardEntityIdsWithShots(merged.entityIds, merged.shots)],
        shots: (() => {
          const restoredShots = board.shots.map((s) => {
            const firstStill =
              merged.setupStage === "done" &&
              !s.keyframe &&
              s.keyframe_versions?.length === 1
                ? s.keyframe_versions[0]
                : undefined;
            const firstClip =
              merged.setupStage === "done" &&
              !s.clip &&
              !s.covered_by?.shot_id &&
              s.clip_versions?.length === 1 &&
              isLegacyUnselectedClip(s.clip_versions[0])
                ? s.clip_versions[0]
                : undefined;
            const restored: Shot = {
              ...s,
              status: firstClip
                ? ("rendered" as const)
                : s.status === "keyframe_generating"
                  ? firstStill
                    ? ("keyframe_ready" as const)
                    : ("planned" as const)
                  : s.status === "clip_generating"
                    ? ("keyframe_ready" as const)
                    : firstStill && s.status === "planned"
                      ? ("keyframe_ready" as const)
                      : s.status
            };
            if (firstStill) {
              restored.keyframe = firstStill;
            }
            if (firstClip) {
              restored.clip = firstClip;
            }
            return sanitizeShotModelRefs(restored);
          });
          return restoredShots.map((s) => {
            if (!s.clip || s.clip.covers) {
              return s;
            }
            const inferred = inferLegacyCovers(restoredShots, s);
            if (!inferred) {
              return s;
            }
            const migratedClip: ClipVersion = { ...s.clip, covers: inferred };
            const versions = s.clip_versions?.map((version) =>
              !version.covers && sameMediaRef(version, migratedClip)
                ? { ...version, covers: inferred }
                : version
            );
            return versions
              ? { ...s, clip: migratedClip, clip_versions: versions }
              : { ...s, clip: migratedClip };
          });
        })(),
        updatedAt: Date.now()
      };
      if (merged.oneTake) {
        next.oneTake = sanitizeOneTakeDirection(merged.oneTake);
      }
      if (merged.sceneClips) {
        next.sceneClips = merged.sceneClips.map(sanitizeSceneClipDirection);
      }

      const session = getActiveSession(id);
      if (session) {
        if (options?.checkpoint) {
          const replaceDoc: Record<string, unknown> = {
            screenplay: next.screenplay,
            shots: next.shots,
            brief: next.brief,
            style: next.style,
            entityIds: next.entityIds,
            aspectRatio: next.aspectRatio,
            setupStage: next.setupStage,
            genre: next.genre,
            directorModel: next.directorModel,
            imageModel: next.imageModel,
            videoModel: next.videoModel
          };
          if (next.look_preset_ids !== undefined) {
            replaceDoc["look_preset_ids"] = next.look_preset_ids;
          }
          if (next.creativeContext !== undefined) {
            replaceDoc["creative_context"] = next.creativeContext;
          }
          if (next.importSource !== undefined) {
            replaceDoc["importSource"] = next.importSource;
          }
          if (next.setupShotCount !== undefined) {
            replaceDoc["setupShotCount"] = next.setupShotCount;
          }
          if (next.setupDirectedFrom !== undefined) {
            replaceDoc["setupDirectedFrom"] = next.setupDirectedFrom;
          }
          if (next.beats !== undefined) {
            replaceDoc["beats"] = next.beats;
          }
          if (next.oneTake !== undefined) {
            replaceDoc["one_take"] = next.oneTake;
          }
          if (next.sceneClips !== undefined) {
            replaceDoc["scene_clips"] = next.sceneClips;
          }
          const replaceOp: StoryboardOperation = {
            op: "replaceStoryboard",
            document: replaceDoc as unknown as Extract<
              StoryboardOperation,
              { op: "replaceStoryboard" }
            >["document"],
            ...(next.title.length > 0 && { name: next.title }),
            timelineId: next.timelineId
          };
          if (session.isReady()) {
            const res = session.applyOp(replaceOp, {
              label: "Restore storyboard"
            });
            if (res && !res.ok) {
              return;
            }
            const optDoc = session.getOptimisticDoc();
            if (optDoc) {
              set((state) => ({
                boards: {
                  ...state.boards,
                  [id]: liveDocumentToStoryboardBoard(id, optDoc, next)
                }
              }));
            }
            return;
          }
          session.applyOp(replaceOp, { label: "Restore storyboard" });
          set((state) => ({
            boards: { ...state.boards, [id]: next }
          }));
          return;
        }
        if (session.isReady()) {
          void session.reconcile();
          return;
        }
      }

      set((state) => {
        const patch: Partial<StoryboardStoreState> = {
          boards: { ...state.boards, [id]: next }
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

    ensureBoard: (id) =>
      set((state) =>
        state.boards[id]
          ? state
          : { boards: { ...state.boards, [id]: emptyBoard(id) } }
      ),

    applyMerged: (id, board) =>
      set((state) => {
        const previous = state.boards[id];
        const nextBoard = {
          ...board,
          id,
          screenplay: board.screenplay
            ? sanitizeScreenplayModelRefs(board.screenplay)
            : null,
          updatedAt: Date.now(),
          shots: renumberShots(sanitizeShotsModelRefs(board.shots))
        };
        if (board.oneTake) {
          nextBoard.oneTake = sanitizeOneTakeDirection(board.oneTake);
        }
        if (board.sceneClips) {
          nextBoard.sceneClips = board.sceneClips.map(sanitizeSceneClipDirection);
        }
        const liveSession = state.liveSessions[id];
        const rebasedHistory =
          previous && (!liveSession || liveSession.isDisposed())
            ? rebaseHistoryForMerge(state.history, id, (checkpoint) => {
                const [rebased] = rebaseDocumentSnapshots(
                  [checkpoint],
                  previous,
                  nextBoard,
                  storyboardMergeAdapter
                );
                return { ...rebased, shots: renumberShots(rebased.shots) };
              })
            : state.history;
        return {
          boards: { ...state.boards, [id]: nextBoard },
          history: rebasedHistory
        };
      }),

    removeBoard: (id) => {
      snapshots?.clear(id);
      const liveSession = get().liveSessions[id];
      if (liveSession) {
        liveSession.dispose();
      }
      set((state) => {
        if (
          !(id in state.boards) &&
          !(id in state.serverRevisions) &&
          !(id in state.history) &&
          !(id in state.liveSessions)
        ) {
          return state;
        }
        const boards = { ...state.boards };
        delete boards[id];
        const serverRevisions = { ...state.serverRevisions };
        delete serverRevisions[id];
        const liveSessions = { ...state.liveSessions };
        delete liveSessions[id];
        const liveHistories = { ...state.liveHistories };
        delete liveHistories[id];
        const liveRevisions = { ...state.liveRevisions };
        delete liveRevisions[id];
        return {
          boards,
          serverRevisions,
          liveSessions,
          liveHistories,
          liveRevisions,
          history: clearHistory(state.history, id)
        };
      });
    },

    getBoard: (id) => get().boards[id]
  };
}
