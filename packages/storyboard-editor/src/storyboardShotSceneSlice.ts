import type {
  Scene,
  Shot,
  StoryboardOperation,
  StoryboardScenePatch,
  StoryboardShotFieldName
} from "@nodetool-ai/protocol";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import { structuralEqual as isEqual } from "@nodetool-ai/editor-kit/documentMerge";
import { sceneOrder, scenesAreContiguous } from "./sceneOrder.js";
import {
  sanitizeShotModelPatch,
  sanitizeShotModelRefs
} from "./shotModelRef.js";
import {
  DIRECT_SHOT_PATCH_FIELDS,
  blankShot,
  boardScenes,
  materializeLegacyScene,
  normalizeUndefinedToNull,
  patchShot,
  structural,
  withScene
} from "./storyboardShotHelpers.js";
import {
  withBoard,
  type StoryboardSliceContext,
  type StoryboardStoreState
} from "./storyboardStoreTypes.js";
import type { ScenePatch } from "./storyboardTypes.js";

export type StoryboardShotSceneSlice = Pick<
  StoryboardStoreState,
  | "upsertShot"
  | "updateShot"
  | "applyShotDraft"
  | "removeShot"
  | "removeShots"
  | "addShot"
  | "reorderShots"
  | "insertShot"
  | "duplicateShot"
  | "moveShot"
  | "nudgeShot"
  | "updateScene"
  | "createScene"
  | "mergeSceneIntoPrevious"
  | "selectShot"
>;

export function createStoryboardShotSceneSlice({
  set,
  get,
  dispatchLiveOp
}: StoryboardSliceContext): StoryboardShotSceneSlice {
  return {
    upsertShot: (boardId, rawShot) => {
      const shot = sanitizeShotModelRefs(rawShot);
      if (
        dispatchLiveOp(
          boardId,
          {
            op: "upsertShot",
            shot: shot as unknown as Extract<
              StoryboardOperation,
              { op: "upsertShot" }
            >["shot"]
          },
          { label: "Upsert shot" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const existing = b.shots.find((s) => s.id === shot.id);
          if (existing && isEqual(existing, shot)) {
            return null;
          }
          return {
            ...b,
            shots: existing
              ? b.shots.map((s) => (s.id === shot.id ? shot : s))
              : [...b.shots, shot]
          };
        })
      );
    },

    updateShot: (boardId, shotId, patch) => {
      const cleanPatch = sanitizeShotModelPatch(patch);
      const keys = Object.keys(cleanPatch).sort();
      const groupId = `shot:${shotId}:${keys.join(",")}`;
      const hasUndefinedRemoval = keys.some(
        (k) => (cleanPatch as Record<string, unknown>)[k] === undefined
      );
      const existingShot = get().boards[boardId]?.shots.find(
        (s) => s.id === shotId
      );
      let liveOp: StoryboardOperation;
      if (hasUndefinedRemoval && existingShot) {
        const nextShotRecord: Record<string, unknown> = { ...existingShot };
        for (const k of keys) {
          const val = (cleanPatch as Record<string, unknown>)[k];
          if (val === undefined) {
            delete nextShotRecord[k];
          } else {
            nextShotRecord[k] = val;
          }
        }
        if (
          cleanPatch.status !== undefined &&
          cleanPatch.status !== "failed" &&
          "failure_reason" in nextShotRecord
        ) {
          delete nextShotRecord["failure_reason"];
        }
        const nextShot = sanitizeShotModelRefs(nextShotRecord as unknown as Shot);
        liveOp = {
          op: "upsertShot",
          shot: nextShot as unknown as Extract<
            StoryboardOperation,
            { op: "upsertShot" }
          >["shot"]
        };
      } else {
        const definedPatch: Record<string, unknown> = {};
        for (const k of keys) {
          const val = (cleanPatch as Record<string, unknown>)[k];
          if (val !== undefined) {
            definedPatch[k] = val;
          }
        }
        if (Object.keys(definedPatch).length === 0) {
          return;
        }
        const singleKey =
          Object.keys(definedPatch).length === 1
            ? Object.keys(definedPatch)[0]!
            : null;
        liveOp =
          singleKey !== null && DIRECT_SHOT_PATCH_FIELDS.has(singleKey)
            ? {
                op: "patchShotField",
                shotId,
                field: singleKey as StoryboardShotFieldName,
                value: definedPatch[singleKey]
              }
            : {
                op: "updateShot",
                shotId,
                patch: definedPatch
              };
      }
      if (
        dispatchLiveOp(boardId, liveOp, {
          groupId,
          label: "Edit shot"
        }).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => patchShot(b, shotId, patch), {
          coalesceKey: groupId
        })
      );
    },

    applyShotDraft: (boardId, shotId, commit) => {
      const cleanDraftPatch = sanitizeShotModelPatch(commit.shot) as Record<
        string,
        unknown
      >;
      const hasUndefinedDraftRemoval = Object.values(cleanDraftPatch).some(
        (v) => v === undefined
      );
      const definedDraftPatch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(cleanDraftPatch)) {
        if (v !== undefined) {
          definedDraftPatch[k] = v;
        }
      }
      if (
        dispatchLiveOp(
          boardId,
          {
            op: "applyShotDraft",
            shotId,
            patch: hasUndefinedDraftRemoval
              ? definedDraftPatch
              : normalizeUndefinedToNull(cleanDraftPatch),
            sceneId: commit.sceneId,
            ...(commit.lighting !== undefined && { lighting: commit.lighting })
          },
          { label: "Update shot" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (board) => {
          const target = board.shots.find((shot) => shot.id === shotId);
          if (!target) {
            return null;
          }
          let next = patchShot(board, shotId, commit.shot);
          if ((target.scene_id ?? null) !== commit.sceneId) {
            const seeded = materializeLegacyScene(next);
            const targetSceneId = commit.sceneId ?? seeded.sceneId;
            const ordered = sceneOrder(seeded.shots).flatMap(
              (group) => group.shots
            );
            const from = ordered.findIndex((shot) => shot.id === shotId);
            const moved = withScene(ordered[from], targetSceneId);
            const rest = ordered.filter((shot) => shot.id !== shotId);
            const run = rest.flatMap((shot, index) =>
              (shot.scene_id ?? null) === targetSceneId ? [index] : []
            );
            const at =
              run.length > 0
                ? run[0] + run.length
                : Math.min(Math.max(from, 0), rest.length);
            next =
              structural(
                next,
                [...rest.slice(0, at), moved, ...rest.slice(at)],
                seeded.scenes
              ) ?? next;
          }
          if (commit.sceneId && commit.lighting !== undefined) {
            const scenes = boardScenes(next);
            const scene = scenes.find(
              (candidate) => candidate.id === commit.sceneId
            );
            if (scene && scene.lighting !== commit.lighting) {
              next =
                structural(
                  next,
                  next.shots,
                  scenes.map((candidate) =>
                    candidate.id === commit.sceneId
                      ? { ...candidate, lighting: commit.lighting }
                      : candidate
                  )
                ) ?? next;
            }
          }
          return next === board ? null : next;
        })
      );
    },

    removeShot: (boardId, shotId) => {
      if (
        dispatchLiveOp(
          boardId,
          { op: "removeShot", shotId },
          { label: "Remove shot" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          if (!b.shots.some((s) => s.id === shotId)) {
            return null;
          }
          const next = structural(
            b,
            b.shots
              .filter((s) => s.id !== shotId)
              .map(
                (s): Shot =>
                  s.covered_by?.shot_id === shotId
                    ? {
                        ...s,
                        covered_by: null,
                        status:
                          s.status === "rendered" && !s.clip
                            ? s.keyframe
                              ? "keyframe_ready"
                              : "planned"
                            : s.status
                      }
                    : s
              )
          );
          return (
            next && {
              ...next,
              activeShotId: b.activeShotId === shotId ? null : b.activeShotId
            }
          );
        })
      );
    },

    removeShots: (boardId, shotIds) => {
      if (shotIds.length > 0) {
        if (
          dispatchLiveOp(
            boardId,
            { op: "removeShots", shotIds: [...shotIds] },
            { label: "Remove shots" }
          ).handled
        ) {
          return;
        }
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const removed = new Set(shotIds);
          if (removed.size === 0 || !b.shots.some((s) => removed.has(s.id))) {
            return null;
          }
          const next = structural(
            b,
            b.shots
              .filter((s) => !removed.has(s.id))
              .map(
                (s): Shot =>
                  s.covered_by && removed.has(s.covered_by.shot_id)
                    ? {
                        ...s,
                        covered_by: null,
                        status:
                          s.status === "rendered" && !s.clip
                            ? s.keyframe
                              ? "keyframe_ready"
                              : "planned"
                            : s.status
                      }
                    : s
              )
          );
          return (
            next && {
              ...next,
              activeShotId:
                b.activeShotId && removed.has(b.activeShotId)
                  ? null
                  : b.activeShotId
            }
          );
        })
      );
    },

    addShot: (boardId) => {
      if (!get().boards[boardId]) {
        return null;
      }
      const id = createEditingInstance();
      const live = dispatchLiveOp(
        boardId,
        { op: "addShot", shotId: id },
        { label: "Add shot" }
      );
      if (live.handled) {
        if (live.result?.ok) {
          get().selectShot(boardId, id);
          return id;
        }
        return null;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const last = b.shots.reduce<Shot | null>(
            (latest, shot) =>
              latest === null || shot.index >= latest.index ? shot : latest,
            null
          );
          const shot: Shot = {
            type: "shot",
            id,
            index: b.shots.length,
            action: "",
            status: "planned"
          };
          if (last?.scene_id) {
            shot.scene_id = last.scene_id;
          }
          return { ...b, shots: [...b.shots, shot], activeShotId: id };
        })
      );
      return id;
    },

    reorderShots: (boardId, orderedIds) => {
      if (
        dispatchLiveOp(
          boardId,
          { op: "reorderShots", orderedIds },
          { label: "Reorder shots" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const byId = new Map(b.shots.map((s) => [s.id, s]));
          const reordered = orderedIds
            .map((id) => byId.get(id) ?? null)
            .filter((s): s is Shot => s !== null);
          const named = new Set(orderedIds);
          for (const s of b.shots) {
            if (!named.has(s.id)) {
              reordered.push(s);
            }
          }
          if (!scenesAreContiguous(reordered)) {
            return null;
          }
          return structural(b, reordered);
        })
      );
    },

    insertShot: (boardId, afterShotId) => {
      const board = get().boards[boardId];
      if (!board) {
        return null;
      }
      const id = createEditingInstance();
      const live = dispatchLiveOp(
        boardId,
        {
          op: "insertShot",
          afterShotId: afterShotId ?? null,
          newShotId: id
        },
        { label: "Insert shot" }
      );
      if (live.handled) {
        if (live.result?.ok) {
          get().selectShot(boardId, id);
          return id;
        }
        return null;
      }
      const after = board.shots.find((s) => s.id === afterShotId);
      set((state) =>
        withBoard(state, boardId, (b) => {
          const at = after
            ? b.shots.findIndex((s) => s.id === after.id) + 1
            : b.shots.length;
          const shots = [...b.shots];
          shots.splice(at, 0, blankShot(id, after?.scene_id ?? null));
          const next = structural(b, shots);
          return next && { ...next, activeShotId: id };
        })
      );
      return id;
    },

    duplicateShot: (boardId, shotId) => {
      const source = get().boards[boardId]?.shots.find((s) => s.id === shotId);
      if (!source) {
        return null;
      }
      const id = createEditingInstance();
      const live = dispatchLiveOp(
        boardId,
        { op: "duplicateShot", shotId, newShotId: id },
        { label: "Duplicate shot" }
      );
      if (live.handled) {
        if (live.result?.ok) {
          get().selectShot(boardId, id);
          return id;
        }
        return null;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const at = b.shots.findIndex((s) => s.id === shotId);
          if (at === -1) {
            return null;
          }
          const copy: Shot = sanitizeShotModelRefs({
            ...b.shots[at],
            id,
            duration_source: "manual"
          });
          delete copy.script_line_ids;
          delete copy.script_text_snapshot;
          delete copy.covered_by;
          const shots = [...b.shots];
          shots.splice(at + 1, 0, copy);
          const next = structural(b, shots);
          return next && { ...next, activeShotId: id };
        })
      );
      return id;
    },

    moveShot: (boardId, shotId, sceneId, position) => {
      if (
        dispatchLiveOp(
          boardId,
          { op: "moveShot", shotId, sceneId, position },
          { label: "Move shot" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          if (!b.shots.some((s) => s.id === shotId)) {
            return null;
          }
          const seeded = materializeLegacyScene(b);
          const targetSceneId = sceneId ?? seeded.sceneId;
          const ordered = sceneOrder(seeded.shots).flatMap((g) => g.shots);
          const from = ordered.findIndex((s) => s.id === shotId);
          const moved = withScene(ordered[from], targetSceneId);
          const rest = ordered.filter((s) => s.id !== shotId);
          const run: number[] = [];
          rest.forEach((s, i) => {
            if ((s.scene_id ?? null) === targetSceneId) {
              run.push(i);
            }
          });
          const at =
            run.length > 0
              ? run[0] + Math.max(0, Math.min(position, run.length))
              : Math.min(Math.max(from, 0), rest.length);
          const shots = [...rest.slice(0, at), moved, ...rest.slice(at)];
          return structural(b, shots, seeded.scenes);
        })
      );
    },

    nudgeShot: (boardId, shotId, direction) => {
      if (
        dispatchLiveOp(
          boardId,
          { op: "nudgeShot", shotId, direction: direction === "up" ? -1 : 1 },
          { label: "Nudge shot" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const groups = sceneOrder(b.shots);
          const group = groups.find((g) => g.shots.some((s) => s.id === shotId));
          if (!group) {
            return null;
          }
          const from = group.shots.findIndex((s) => s.id === shotId);
          const to = direction === "up" ? from - 1 : from + 1;
          if (to < 0 || to >= group.shots.length) {
            return null;
          }
          const swapped = [...group.shots];
          swapped[from] = group.shots[to];
          swapped[to] = group.shots[from];
          return structural(
            b,
            groups.flatMap((g) => (g === group ? swapped : g.shots))
          );
        })
      );
    },

    updateScene: (boardId, sceneId, patch) => {
      const livePatch: StoryboardScenePatch = {};
      if ("slugline" in patch && patch.slugline !== undefined) {
        livePatch.slugline = patch.slugline;
      }
      if ("lighting" in patch) {
        livePatch.lighting = patch.lighting ?? null;
      }
      const groupId = `scene:${sceneId}:${Object.keys(patch).sort().join(",")}`;
      if (
        dispatchLiveOp(
          boardId,
          { op: "updateScene", sceneId, patch: livePatch },
          { groupId, label: "Edit scene" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(
          state,
          boardId,
          (b) => {
            const scenes = boardScenes(b);
            const target = scenes.find((scene) => scene.id === sceneId);
            if (!target) {
              return null;
            }
            const keys = Object.keys(patch) as Array<keyof ScenePatch>;
            if (keys.every((k) => Object.is(target[k], patch[k]))) {
              return null;
            }
            return structural(
              b,
              b.shots,
              scenes.map((scene) =>
                scene.id === sceneId ? { ...scene, ...patch } : scene
              )
            );
          },
          { coalesceKey: groupId }
        )
      );
    },

    createScene: (boardId, afterSceneId) => {
      if (!get().boards[boardId]) {
        return null;
      }
      const sceneId = createEditingInstance();
      const shotId = createEditingInstance();
      const live = dispatchLiveOp(
        boardId,
        {
          op: "createScene",
          afterSceneId: afterSceneId ?? null,
          sceneId,
          shotId
        },
        { label: "Create scene" }
      );
      if (live.handled) {
        if (live.result?.ok) {
          get().selectShot(boardId, shotId);
          return sceneId;
        }
        return null;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const seeded = materializeLegacyScene(b);
          const groups = sceneOrder(seeded.shots, seeded.scenes);
          const after = groups.findIndex((g) => g.sceneId === afterSceneId);
          const ordered = groups.flatMap((g) => g.shots);
          const at =
            after === -1
              ? ordered.length
              : groups
                  .slice(0, after + 1)
                  .reduce((n, g) => n + g.shots.length, 0);
          const shots = [...ordered];
          shots.splice(at, 0, blankShot(shotId, sceneId));
          const scene: Scene = { type: "scene", id: sceneId, slugline: "" };
          const next = structural(b, shots, [...seeded.scenes, scene]);
          return next && { ...next, activeShotId: shotId };
        })
      );
      return sceneId;
    },

    mergeSceneIntoPrevious: (boardId, sceneId) => {
      if (
        dispatchLiveOp(
          boardId,
          { op: "mergeSceneIntoPrevious", sceneId },
          { label: "Merge scene" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const groups = sceneOrder(b.shots, boardScenes(b));
          const at = groups.findIndex((g) => g.sceneId === sceneId);
          if (at <= 0) {
            return null;
          }
          const into = groups[at - 1].sceneId;
          return structural(
            b,
            groups.flatMap((g) =>
              g === groups[at] ? g.shots.map((s) => withScene(s, into)) : g.shots
            )
          );
        })
      );
    },

    selectShot: (boardId, shotId) =>
      set((state) =>
        withBoard(
          state,
          boardId,
          (b) =>
            b.activeShotId === shotId ? null : { ...b, activeShotId: shotId },
          false
        )
      )
  };
}
