import type {
  CreativeContext,
  Screenplay,
  StoryboardOperation
} from "@nodetool-ai/protocol";
import { boardEntityIdsWithShots } from "@nodetool-ai/protocol";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import { pushHistory } from "@nodetool-ai/editor-kit/documentHistory";
import {
  linkedShots,
  reprojectedShots,
  unlinkedScreenplay,
  unlinkedShots
} from "./scriptStoryboardLink.js";
import {
  sanitizeScreenplayModelRefs,
  sanitizeShotModelRefs
} from "./shotModelRef.js";
import { patchShot, sameShots } from "./storyboardShotHelpers.js";
import {
  withBoard,
  type StoryboardSliceContext,
  type StoryboardStoreState
} from "./storyboardStoreTypes.js";
import { emptyBoard, type StoryboardBoard } from "./storyboardTypes.js";

export type StoryboardBoardMetaSlice = Pick<
  StoryboardStoreState,
  | "setScreenplay"
  | "applyTextEdit"
  | "setBrief"
  | "setStyle"
  | "setLookPresetIds"
  | "setCreativeContext"
  | "setSetup"
  | "setEntityIds"
  | "toggleShotEntity"
  | "setTitle"
  | "setAspectRatio"
  | "setDirectorModel"
  | "setImageModel"
  | "setVideoModel"
  | "setTimelineLink"
  | "setScriptLink"
  | "reprojectShots"
  | "clearScriptLink"
  | "setStylePreset"
>;

export function createStoryboardBoardMetaSlice({
  set,
  get,
  getActiveSession,
  dispatchLiveOp
}: StoryboardSliceContext): StoryboardBoardMetaSlice {
  return {
    setScreenplay: (boardId, rawScreenplay) => {
      const screenplay = sanitizeScreenplayModelRefs(rawScreenplay);
      const session = getActiveSession(boardId);
      if (session && session.isReady()) {
        const setScreenplayOp: StoryboardOperation = {
          op: "setScreenplay",
          screenplay: screenplay as unknown as Extract<
            StoryboardOperation,
            { op: "setScreenplay" }
          >["screenplay"]
        };
        if (typeof screenplay.title === "string" && screenplay.title.trim().length > 0) {
          session.applyBatch(
            [setScreenplayOp, { op: "setBoardMeta", name: screenplay.title }],
            { label: "Set screenplay" }
          );
        } else {
          session.applyOp(setScreenplayOp, { label: "Set screenplay" });
        }
        return;
      }
      if (session && !session.isReady()) {
        const setScreenplayOp: StoryboardOperation = {
          op: "setScreenplay",
          screenplay: screenplay as unknown as Extract<
            StoryboardOperation,
            { op: "setScreenplay" }
          >["screenplay"]
        };
        if (typeof screenplay.title === "string" && screenplay.title.trim().length > 0) {
          session.applyBatch(
            [setScreenplayOp, { op: "setBoardMeta", name: screenplay.title }],
            { label: "Set screenplay" }
          );
        } else {
          session.applyOp(setScreenplayOp, { label: "Set screenplay" });
        }
      }
      set((state) => {
        const prev = state.boards[boardId];
        const board = prev ?? emptyBoard(boardId);
        const currentShots = new Map(board.shots.map((shot) => [shot.id, shot]));
        const shots = screenplay.shots.map((shot) => {
          const current = currentShots.get(shot.id);
          if (!current) return sanitizeShotModelRefs(shot);
          return sanitizeShotModelRefs({
            ...current,
            ...shot,
            keyframe: current.keyframe,
            keyframe_versions: current.keyframe_versions,
            clip: current.clip,
            clip_versions: current.clip_versions,
            covered_by: current.covered_by,
            status: current.status
          });
        });
        const next: StoryboardBoard = {
          ...board,
          screenplay,
          shots,
          title: screenplay.title || board.title,
          aspectRatio: screenplay.aspect_ratio ?? board.aspectRatio,
          style: screenplay.style_bible ?? board.style,
          entityIds: [
            ...boardEntityIdsWithShots(
              screenplay.entity_ids ?? board.entityIds,
              shots
            )
          ],
          brief:
            screenplay.brief ??
            (board.brief.trim() ? board.brief : (screenplay.logline ?? "")),
          setupDirectedFrom: null,
          updatedAt: Date.now()
        };
        const patch: Partial<StoryboardStoreState> = {
          boards: { ...state.boards, [boardId]: next }
        };
        const liveSession = state.liveSessions[boardId];
        if (prev && (!liveSession || liveSession.isDisposed())) {
          patch.history = pushHistory(
            state.history,
            boardId,
            prev,
            null,
            Date.now()
          );
        }
        return patch;
      });
    },

    applyTextEdit: (boardId, edit) => {
      if (
        dispatchLiveOp(
          boardId,
          {
            op: "applyTextEdit",
            screenplay: edit.screenplay as unknown as Extract<
              StoryboardOperation,
              { op: "applyTextEdit" }
            >["screenplay"],
            shots: edit.shots as unknown as Extract<
              StoryboardOperation,
              { op: "applyTextEdit" }
            >["shots"],
            brief: edit.brief,
            style: edit.style,
            entityIds: edit.entityIds,
            aspectRatio: edit.aspectRatio,
            genre: edit.genre,
            ...(edit.look_preset_ids !== undefined && {
              look_preset_ids: edit.look_preset_ids
            })
          },
          { groupId: "text", label: "Edit storyboard text" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => ({ ...b, ...edit }), {
          coalesceKey: "text"
        })
      );
    },

    setBrief: (boardId, brief) => {
      if (
        dispatchLiveOp(
          boardId,
          { op: "setBoardMeta", brief },
          { groupId: "brief", label: "Edit brief" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(
          state,
          boardId,
          (b) => (b.brief === brief ? null : { ...b, brief }),
          { coalesceKey: "brief" }
        )
      );
    },

    setStyle: (boardId, style) => {
      if (
        dispatchLiveOp(
          boardId,
          { op: "setBoardMeta", style },
          { groupId: "style", label: "Edit style" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(
          state,
          boardId,
          (b) => (b.style === style ? null : { ...b, style }),
          { coalesceKey: "style" }
        )
      );
    },

    setLookPresetIds: (boardId, ids) => {
      if (
        dispatchLiveOp(
          boardId,
          { op: "setBoardMeta", look_preset_ids: [...ids] },
          { label: "Update look presets" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (board) =>
          JSON.stringify(board.look_preset_ids ?? []) === JSON.stringify(ids)
            ? null
            : { ...board, look_preset_ids: [...ids] }
        )
      );
    },

    setCreativeContext: (boardId, creativeContext) => {
      if (
        dispatchLiveOp(
          boardId,
          { op: "setBoardMeta", creative_context: creativeContext ?? null },
          { label: "Update creative context" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (board) => {
          if (board.creativeContext === creativeContext) return null;
          if (creativeContext === undefined) {
            const next = { ...board };
            delete next.creativeContext;
            return next;
          }
          return { ...board, creativeContext };
        })
      );
    },

    setSetup: (boardId, patch) => {
      const metaOp: Extract<StoryboardOperation, { op: "setBoardMeta" }> = {
        op: "setBoardMeta",
        ...(patch.brief !== undefined && { brief: patch.brief }),
        ...(patch.genre !== undefined && { genre: patch.genre }),
        ...(patch.stage !== undefined && { setupStage: patch.stage }),
        ...(patch.shotCount !== undefined && { setupShotCount: patch.shotCount }),
        ...(patch.directedFrom !== undefined && {
          setupDirectedFrom: patch.directedFrom
        }),
        ...(patch.importSource !== undefined && {
          importSource: patch.importSource
        }),
        ...(patch.creative_context !== undefined && {
          creative_context: patch.creative_context
        }),
        ...(patch.production_review_fingerprint !== undefined && {
          production_review_fingerprint: patch.production_review_fingerprint
        })
      };
      const groupId = `setup:${Object.keys(patch).sort().join(",")}`;
      if (dispatchLiveOp(boardId, metaOp, { groupId, label: "Update setup" }).handled) {
        return;
      }
      set((state) =>
        withBoard(
          state,
          boardId,
          (b) => {
            const next: StoryboardBoard = { ...b };
            if (
              patch.creative_context !== undefined ||
              patch.production_review_fingerprint !== undefined
            ) {
              const screenplay: Screenplay & {
                creative_context?: CreativeContext;
                production_review_fingerprint?: string;
              } = {
                ...(b.screenplay ?? {
                  type: "screenplay" as const,
                  id: createEditingInstance(),
                  title: b.title,
                  shots: [...b.shots]
                })
              };
              if (patch.creative_context !== undefined) {
                screenplay.creative_context = patch.creative_context;
              }
              if (patch.production_review_fingerprint !== undefined) {
                screenplay.production_review_fingerprint =
                  patch.production_review_fingerprint;
              }
              next.screenplay = screenplay;
              if (patch.creative_context !== undefined) {
                next.creativeContext = patch.creative_context;
              }
            }
            if (patch.brief !== undefined) next.brief = patch.brief;
            if (patch.genre !== undefined) next.genre = patch.genre;
            if (patch.stage !== undefined) next.setupStage = patch.stage;
            if (patch.shotCount !== undefined) {
              next.setupShotCount = patch.shotCount;
            }
            if (patch.directedFrom !== undefined) {
              next.setupDirectedFrom = patch.directedFrom;
            }
            if (patch.importSource !== undefined) {
              next.importSource = patch.importSource;
            }
            return next.brief === b.brief &&
              next.screenplay === b.screenplay &&
              next.genre === b.genre &&
              next.setupStage === b.setupStage &&
              next.setupShotCount === b.setupShotCount &&
              next.setupDirectedFrom === b.setupDirectedFrom &&
              next.importSource === b.importSource
              ? null
              : next;
          },
          { coalesceKey: groupId }
        )
      );
    },

    setEntityIds: (boardId, entityIds) => {
      if (
        dispatchLiveOp(
          boardId,
          { op: "setEntityIds", entityIds: [...entityIds] },
          { label: "Update entities" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          if (
            b.entityIds.length === entityIds.length &&
            b.entityIds.every((id, i) => id === entityIds[i])
          ) {
            return null;
          }
          const kept = new Set(entityIds);
          const removed = new Set(b.entityIds.filter((id) => !kept.has(id)));
          const shots =
            removed.size === 0
              ? b.shots
              : b.shots.map((shot) =>
                  shot.entity_ids?.some((id) => removed.has(id))
                    ? {
                        ...shot,
                        entity_ids: shot.entity_ids.filter(
                          (id) => !removed.has(id)
                        )
                      }
                    : shot
                );
          const beats =
            removed.size === 0 || !b.beats
              ? b.beats
              : b.beats.map((beat) =>
                  beat.entity_ids?.some((id) => removed.has(id))
                    ? {
                        ...beat,
                        entity_ids: beat.entity_ids.filter(
                          (id) => !removed.has(id)
                        )
                      }
                    : beat
                );
          const nextBoard: StoryboardBoard = {
            ...b,
            entityIds,
            shots
          };
          if (beats !== undefined) {
            nextBoard.beats = beats;
          }
          return nextBoard;
        })
      );
    },

    toggleShotEntity: (boardId, shotId, entityId, currentIds) => {
      if (
        dispatchLiveOp(
          boardId,
          { op: "toggleShotEntity", shotId, entityId, currentIds },
          { label: "Toggle shot entity" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const target = b.shots.find((s) => s.id === shotId);
          if (!target) {
            return null;
          }
          const base = target.entity_ids ?? currentIds;
          const entity_ids = base.includes(entityId)
            ? base.filter((id) => id !== entityId)
            : [...base, entityId];
          return patchShot(b, shotId, { entity_ids });
        })
      );
    },

    setTitle: (boardId, title) => {
      if (
        dispatchLiveOp(
          boardId,
          { op: "setBoardMeta", name: title },
          { groupId: "title", label: "Rename storyboard" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(
          state,
          boardId,
          (b) => (b.title === title ? null : { ...b, title }),
          { coalesceKey: "title" }
        )
      );
    },

    setAspectRatio: (boardId, aspectRatio) => {
      if (
        dispatchLiveOp(
          boardId,
          { op: "setBoardMeta", aspectRatio },
          { label: "Change aspect ratio" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) =>
          b.aspectRatio === aspectRatio ? null : { ...b, aspectRatio }
        )
      );
    },

    setDirectorModel: (boardId, model) => {
      if (
        dispatchLiveOp(
          boardId,
          {
            op: "setBoardMeta",
            directorModel: model as unknown as Extract<
              StoryboardOperation,
              { op: "setBoardMeta" }
            >["directorModel"]
          },
          { label: "Change director model" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) =>
          b.directorModel?.id === model?.id &&
          b.directorModel?.provider === model?.provider
            ? null
            : { ...b, directorModel: model }
        )
      );
    },

    setImageModel: (boardId, model) => {
      if (
        dispatchLiveOp(
          boardId,
          {
            op: "setBoardMeta",
            imageModel: model as unknown as Extract<
              StoryboardOperation,
              { op: "setBoardMeta" }
            >["imageModel"]
          },
          { label: "Change image model" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) =>
          b.imageModel?.id === model?.id &&
          b.imageModel?.provider === model?.provider
            ? null
            : { ...b, imageModel: model }
        )
      );
    },

    setVideoModel: (boardId, model) => {
      if (
        dispatchLiveOp(
          boardId,
          {
            op: "setBoardMeta",
            videoModel: model as unknown as Extract<
              StoryboardOperation,
              { op: "setBoardMeta" }
            >["videoModel"]
          },
          { label: "Change video model" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) =>
          b.videoModel?.id === model?.id &&
          b.videoModel?.provider === model?.provider
            ? null
            : { ...b, videoModel: model }
        )
      );
    },

    setTimelineLink: (boardId, timelineId) => {
      if (
        dispatchLiveOp(boardId, { op: "setBoardMeta", timelineId }).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(
          state,
          boardId,
          (b) => (b.timelineId === timelineId ? null : { ...b, timelineId }),
          false
        )
      );
    },

    setScriptLink: (boardId, scriptId, lineIdsByShotId, textByLineId) => {
      if (
        dispatchLiveOp(boardId, {
          op: "setScriptLink",
          scriptId,
          lineIdsByShotId,
          textByLineId: Object.fromEntries(textByLineId)
        }).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(
          state,
          boardId,
          (b) => {
            if (!b.screenplay) {
              return null;
            }
            const shots = linkedShots(b.shots, lineIdsByShotId, textByLineId);
            return {
              ...b,
              screenplay: { ...b.screenplay, script_id: scriptId, shots },
              shots
            };
          },
          false
        )
      );
    },

    reprojectShots: (boardId, source, shotIds) => {
      const currentBoard = get().boards[boardId];
      if (currentBoard && getActiveSession(boardId)) {
        const nextShots = reprojectedShots(currentBoard.shots, source, shotIds);
        if (nextShots === currentBoard.shots) {
          return;
        }
        const prevById = new Map(currentBoard.shots.map((s) => [s.id, s]));
        const shotPatches = nextShots
          .filter((s) => prevById.get(s.id) !== s)
          .map((s) => ({
            shotId: s.id,
            dialogue: s.dialogue ?? null,
            narration: s.narration ?? null,
            script_text_snapshot: s.script_text_snapshot ?? null,
            ...(s.duration_seconds !== undefined && {
              duration_seconds: s.duration_seconds
            }),
            ...(s.duration_source !== undefined && {
              duration_source: s.duration_source
            })
          }));
        if (
          dispatchLiveOp(
            boardId,
            { op: "reprojectScriptShots", shotPatches },
            { label: "Reproject script shots" }
          ).handled
        ) {
          return;
        }
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const shots = reprojectedShots(b.shots, source, shotIds);
          if (shots === b.shots) {
            return null;
          }
          return {
            ...b,
            screenplay: b.screenplay ? { ...b.screenplay, shots } : b.screenplay,
            shots
          };
        })
      );
    },

    clearScriptLink: (boardId) => {
      if (dispatchLiveOp(boardId, { op: "clearScriptLink" }).handled) {
        return;
      }
      set((state) =>
        withBoard(
          state,
          boardId,
          (b) => {
            const shots = unlinkedShots(b.shots);
            const screenplay = unlinkedScreenplay(b.screenplay);
            if (shots === b.shots && screenplay === b.screenplay) {
              return null;
            }
            return {
              ...b,
              screenplay: screenplay ? { ...screenplay, shots } : screenplay,
              shots
            };
          },
          false
        )
      );
    },

    setStylePreset: (boardId, entityId, entities) => {
      const chosen = entities.find((e) => e.id === entityId);
      if (chosen && chosen.kind === "style") {
        const replacedStyleEntityIds = entities
          .filter((e) => e.kind === "style")
          .map((e) => e.id);
        if (
          dispatchLiveOp(
            boardId,
            {
              op: "setStylePreset",
              entityId,
              styleDescriptor: chosen.descriptor,
              replacedStyleEntityIds
            },
            { label: "Apply style preset" }
          ).handled
        ) {
          return;
        }
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          if (!chosen || chosen.kind !== "style") {
            return null;
          }
          const styleIds = new Set(
            entities.filter((e) => e.kind === "style").map((e) => e.id)
          );
          const entityIds = [
            ...b.entityIds.filter((id) => !styleIds.has(id)),
            entityId
          ];
          const shots = b.shots.map((shot) => {
            if (!shot.entity_ids) {
              return shot;
            }
            const entity_ids = [
              ...shot.entity_ids.filter((id) => !styleIds.has(id)),
              entityId
            ];
            return entity_ids.length === shot.entity_ids.length &&
              entity_ids.every((id, i) => id === shot.entity_ids?.[i])
              ? shot
              : { ...shot, entity_ids };
          });
          const unchanged =
            b.style === chosen.descriptor &&
            entityIds.length === b.entityIds.length &&
            entityIds.every((id, i) => id === b.entityIds[i]) &&
            sameShots(shots, b.shots);
          return unchanged
            ? null
            : { ...b, style: chosen.descriptor, entityIds, shots };
        })
      );
    }
  };
}
