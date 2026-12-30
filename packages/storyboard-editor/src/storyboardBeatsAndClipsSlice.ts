import type {
  Shot,
  StoryboardBeat,
  StoryboardBeatPatch,
  StoryboardOperation
} from "@nodetool-ai/protocol";
import { structuralEqual as isEqual } from "@nodetool-ai/editor-kit/documentMerge";
import { scenesAreContiguous } from "./sceneOrder.js";
import {
  sanitizeOneTakeDirection,
  sanitizeSceneClipDirection,
  sanitizeShotModelRefs
} from "./shotModelRef.js";
import {
  hasShotRenderedMedia,
  structural
} from "./storyboardShotHelpers.js";
import {
  withBoard,
  type StoryboardSliceContext,
  type StoryboardStoreState
} from "./storyboardStoreTypes.js";
import { upsertSceneClip } from "./storyboardTypes.js";

export type StoryboardBeatsAndClipsSlice = Pick<
  StoryboardStoreState,
  | "setOneTake"
  | "setSceneClip"
  | "removeSceneClip"
  | "setSceneClips"
  | "setBeats"
  | "addBeat"
  | "updateBeat"
  | "removeBeat"
  | "moveBeat"
>;

export function createStoryboardBeatsAndClipsSlice({
  set,
  dispatchLiveOp
}: StoryboardSliceContext): StoryboardBeatsAndClipsSlice {
  return {
    setOneTake: (boardId, rawOneTake) => {
      const oneTake = sanitizeOneTakeDirection(rawOneTake);
      if (
        dispatchLiveOp(
          boardId,
          { op: "setOneTake", oneTake },
          { groupId: "oneTake", label: "Update one-take direction" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(
          state,
          boardId,
          (b) => (isEqual(b.oneTake, oneTake) ? null : { ...b, oneTake }),
          { coalesceKey: "oneTake" }
        )
      );
    },

    setSceneClip: (boardId, rawSceneClip) => {
      const sceneClip = sanitizeSceneClipDirection(rawSceneClip);
      if (
        dispatchLiveOp(
          boardId,
          { op: "setSceneClip", sceneClip },
          { label: "Update scene clip" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const next = upsertSceneClip(b.sceneClips ?? [], sceneClip);
          return isEqual(b.sceneClips ?? [], next)
            ? null
            : { ...b, sceneClips: next };
        })
      );
    },

    removeSceneClip: (boardId, sceneClipId) => {
      if (
        dispatchLiveOp(
          boardId,
          { op: "removeSceneClip", sceneClipId },
          { label: "Remove scene clip" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) =>
          b.sceneClips?.some((clip) => clip.id === sceneClipId)
            ? {
                ...b,
                sceneClips: b.sceneClips.filter((clip) => clip.id !== sceneClipId)
              }
            : null
        )
      );
    },

    setSceneClips: (boardId, rawSceneClips) => {
      const sceneClips = rawSceneClips.map(sanitizeSceneClipDirection);
      if (
        dispatchLiveOp(
          boardId,
          { op: "setSceneClips", sceneClips },
          { label: "Update scene clips" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) =>
          isEqual(b.sceneClips ?? [], sceneClips) ? null : { ...b, sceneClips }
        )
      );
    },

    setBeats: (boardId, beats) => {
      if (
        dispatchLiveOp(
          boardId,
          {
            op: "setBeats",
            beats: [...beats] as unknown as Extract<
              StoryboardOperation,
              { op: "setBeats" }
            >["beats"]
          },
          { label: "Update beats" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) =>
          isEqual(b.beats ?? [], beats) ? null : { ...b, beats: [...beats] }
        )
      );
    },

    addBeat: (boardId, beat, index) => {
      const addBeatOp: Extract<StoryboardOperation, { op: "addBeat" }> = {
        op: "addBeat",
        beat: beat as unknown as Extract<
          StoryboardOperation,
          { op: "addBeat" }
        >["beat"]
      };
      if (typeof index === "number" && Number.isInteger(index) && index >= 0) {
        addBeatOp.index = index;
      }
      if (dispatchLiveOp(boardId, addBeatOp, { label: "Add beat" }).handled) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const next = [...(b.beats ?? [])];
          const at =
            typeof index === "number" && Number.isInteger(index)
              ? Math.max(0, Math.min(next.length, index))
              : next.length;
          next.splice(at, 0, beat);
          return { ...b, beats: next };
        })
      );
    },

    updateBeat: (boardId, beatId, patch) => {
      const livePatch: StoryboardBeatPatch = {};
      if ("label" in patch && patch.label !== undefined) {
        livePatch.label = patch.label;
      }
      if ("line" in patch && patch.line !== undefined) {
        livePatch.line = patch.line;
      }
      if ("duration_seconds" in patch) {
        livePatch.duration_seconds = patch.duration_seconds ?? null;
      }
      if ("entity_ids" in patch) {
        livePatch.entity_ids = patch.entity_ids ?? null;
      }
      if ("shot_id" in patch) {
        livePatch.shot_id = patch.shot_id ?? null;
      }
      const groupId = `beat:${beatId}:${Object.keys(patch).sort().join(",")}`;
      if (
        dispatchLiveOp(
          boardId,
          { op: "updateBeat", beatId, patch: livePatch },
          { groupId, label: "Edit beat" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(
          state,
          boardId,
          (b) => {
            const current = b.beats ?? [];
            const idx = current.findIndex((entry) => entry.id === beatId);
            if (idx === -1) return null;
            const updated: StoryboardBeat = { ...current[idx], ...patch };
            if (isEqual(current[idx], updated)) return null;
            const nextBeats = [...current];
            nextBeats[idx] = updated;

            let nextShots = b.shots;
            const linkedShotId = updated.shot_id ?? null;
            if (linkedShotId) {
              const shotIdx = b.shots.findIndex((s) => s.id === linkedShotId);
              if (shotIdx !== -1) {
                const target = b.shots[shotIdx];
                const shotPatch: Partial<Shot> = {};
                if (patch.line !== undefined && patch.line !== target.action) {
                  shotPatch.action = patch.line;
                }
                if (
                  patch.label !== undefined &&
                  patch.label.trim().length > 0 &&
                  patch.label.trim() !== (target.slug ?? "")
                ) {
                  shotPatch.slug = patch.label.trim();
                }
                if (
                  patch.duration_seconds !== undefined &&
                  patch.duration_seconds !== target.duration_seconds
                ) {
                  shotPatch.duration_seconds = patch.duration_seconds;
                }
                if (
                  patch.entity_ids !== undefined &&
                  !isEqual(target.entity_ids ?? [], patch.entity_ids)
                ) {
                  shotPatch.entity_ids = [...patch.entity_ids];
                }
                if (Object.keys(shotPatch).length > 0) {
                  nextShots = b.shots.map((s) =>
                    s.id === linkedShotId
                      ? sanitizeShotModelRefs({ ...s, ...shotPatch })
                      : s
                  );
                }
              }
            }

            return { ...b, beats: nextBeats, shots: nextShots };
          },
          { coalesceKey: groupId }
        )
      );
    },

    removeBeat: (boardId, beatId) => {
      if (
        dispatchLiveOp(
          boardId,
          { op: "removeBeat", beatId },
          { label: "Remove beat" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const current = b.beats ?? [];
          const removed = current.find((entry) => entry.id === beatId);
          if (!removed) return null;
          const nextBeats = current.filter((entry) => entry.id !== beatId);
          const linkedShot = removed.shot_id
            ? b.shots.find((s) => s.id === removed.shot_id)
            : undefined;
          if (linkedShot && !hasShotRenderedMedia(linkedShot)) {
            const nextBoard = structural(
              { ...b, beats: nextBeats },
              b.shots.filter((s) => s.id !== linkedShot.id)
            );
            if (nextBoard) {
              return {
                ...nextBoard,
                activeShotId:
                  b.activeShotId === linkedShot.id ? null : b.activeShotId
              };
            }
          }
          return {
            ...b,
            beats: nextBeats
          };
        })
      );
    },

    moveBeat: (boardId, beatId, toIndex) => {
      if (
        dispatchLiveOp(
          boardId,
          { op: "moveBeat", beatId, toIndex: Math.max(0, Math.floor(toIndex)) },
          { label: "Move beat" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const current = b.beats ?? [];
          const from = current.findIndex((entry) => entry.id === beatId);
          if (from === -1) return null;
          const clamped = Math.max(0, Math.min(current.length - 1, toIndex));
          if (from === clamped) return null;
          const nextBeats = [...current];
          const [item] = nextBeats.splice(from, 1);
          nextBeats.splice(clamped, 0, item);

          const desiredShotOrder = nextBeats
            .map((beat) => beat.shot_id)
            .filter((id): id is string => Boolean(id));
          if (desiredShotOrder.length > 1) {
            const shotById = new Map(b.shots.map((s) => [s.id, s]));
            const desiredSet = new Set(desiredShotOrder);
            const linkedSlots: number[] = [];
            b.shots.forEach((shot, i) => {
              if (desiredSet.has(shot.id)) {
                linkedSlots.push(i);
              }
            });
            const orderedLinkedShots = desiredShotOrder
              .map((id) => shotById.get(id))
              .filter((s): s is Shot => Boolean(s));
            if (orderedLinkedShots.length === linkedSlots.length) {
              const proposedShots = [...b.shots];
              linkedSlots.forEach((slot, i) => {
                proposedShots[slot] = orderedLinkedShots[i];
              });
              if (scenesAreContiguous(proposedShots)) {
                const moved = structural(
                  { ...b, beats: nextBeats },
                  proposedShots
                );
                if (moved) {
                  return moved;
                }
              }
            }
          }
          return { ...b, beats: nextBeats };
        })
      );
    }
  };
}
