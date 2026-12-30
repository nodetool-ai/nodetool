import type {
  ImageRef,
  Shot,
  StoryboardOperation,
  VideoRef
} from "@nodetool-ai/protocol";
import { clipCoveragePatches } from "@nodetool-ai/protocol";
import {
  clearWaitsForPickInVersions,
  inferLegacyCovers,
  patchShot,
  pruneIncompatibleClipEditFuture,
  withoutWaitsForPick
} from "./storyboardShotHelpers.js";
import {
  withBoard,
  type StoryboardSliceContext,
  type StoryboardStoreState
} from "./storyboardStoreTypes.js";
import { sameMediaRef } from "./storyboardTypes.js";

export type StoryboardMediaSlice = Pick<
  StoryboardStoreState,
  | "setShotStatus"
  | "setShotKeyframe"
  | "setShotClipEdits"
  | "setShotTakeNotes"
  | "setShotClip"
  | "setShotClipWithEdits"
  | "appendShotKeyframeVersion"
  | "appendShotClipVersion"
  | "acceptKeyframeVersion"
  | "removeKeyframeVersion"
  | "acceptClipVersion"
  | "removeClipVersion"
>;

export function createStoryboardMediaSlice({
  set,
  get,
  getActiveSession,
  dispatchLiveOp
}: StoryboardSliceContext): StoryboardMediaSlice {
  return {
    setShotStatus: (boardId, shotId, status, failureReason) => {
      const reason = failureReason?.trim();
      const setShotStatusOp: Extract<
        StoryboardOperation,
        { op: "setShotStatus" }
      > = {
        op: "setShotStatus",
        shotId,
        status
      };
      if (status === "failed" && reason) {
        setShotStatusOp.failureReason = reason;
      }
      if (dispatchLiveOp(boardId, setShotStatusOp).handled) {
        return;
      }
      set((state) => {
        const patch: Partial<Shot> =
          status === "failed" && reason
            ? { status, failure_reason: reason }
            : { status };
        return withBoard(state, boardId, (b) => patchShot(b, shotId, patch), false);
      });
    },

    setShotKeyframe: (boardId, shotId, keyframe) => {
      if (
        dispatchLiveOp(
          boardId,
          {
            op: "setShotKeyframe",
            shotId,
            keyframe: keyframe as unknown as Extract<
              StoryboardOperation,
              { op: "setShotKeyframe" }
            >["keyframe"]
          },
          { label: "Set keyframe" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const target = b.shots.find((s) => s.id === shotId);
          if (!target) {
            return b;
          }
          const versions =
            target.keyframe_versions ??
            (target.keyframe ? [target.keyframe] : []);
          const exists = versions.some((v) => sameMediaRef(v, keyframe));
          return patchShot(b, shotId, {
            keyframe,
            keyframe_versions: exists ? versions : [...versions, keyframe]
          });
        })
      );
    },

    setShotClipEdits: (boardId, shotId, update) => {
      const currentBoard = get().boards[boardId];
      const currentTarget = currentBoard?.shots.find((s) => s.id === shotId);
      if (currentTarget && getActiveSession(boardId)) {
        const nextEdits = update(currentTarget.clip_edits ?? []);
        if (
          dispatchLiveOp(boardId, {
            op: "setShotClipEdits",
            shotId,
            clipEdits: nextEdits as unknown as Extract<
              StoryboardOperation,
              { op: "setShotClipEdits" }
            >["clipEdits"]
          }).handled
        ) {
          return;
        }
      }
      set((state) => {
        const board = state.boards[boardId];
        if (!board) {
          return state;
        }
        const target = board.shots.find((s) => s.id === shotId);
        if (!target) {
          return state;
        }
        const nextEdits = update(target.clip_edits ?? []);
        const nextBoard = patchShot(board, shotId, { clip_edits: nextEdits });
        if (nextBoard === board) {
          return state;
        }
        const now = Date.now();
        const history = pruneIncompatibleClipEditFuture(
          state.history,
          boardId,
          shotId,
          nextEdits
        );
        return {
          boards: { ...state.boards, [boardId]: { ...nextBoard, updatedAt: now } },
          ...(history !== state.history && { history })
        };
      });
    },

    setShotTakeNotes: (boardId, shotId, update) => {
      const currentBoard = get().boards[boardId];
      const currentTarget = currentBoard?.shots.find((s) => s.id === shotId);
      if (currentTarget && getActiveSession(boardId)) {
        const nextNotes = update(currentTarget.take_notes ?? []);
        if (
          dispatchLiveOp(boardId, {
            op: "setShotTakeNotes",
            shotId,
            takeNotes: nextNotes as unknown as Extract<
              StoryboardOperation,
              { op: "setShotTakeNotes" }
            >["takeNotes"]
          }).handled
        ) {
          return;
        }
      }
      set((state) =>
        withBoard(
          state,
          boardId,
          (b) => {
            const target = b.shots.find((s) => s.id === shotId);
            return target
              ? patchShot(b, shotId, {
                  take_notes: update(target.take_notes ?? [])
                })
              : null;
          },
          false
        )
      );
    },

    setShotClip: (boardId, shotId, clip) => {
      if (
        dispatchLiveOp(
          boardId,
          {
            op: "setShotClip",
            shotId,
            clip: clip as unknown as Extract<
              StoryboardOperation,
              { op: "setShotClip" }
            >["clip"]
          },
          { label: "Set clip" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const target = b.shots.find((s) => s.id === shotId);
          if (!target) {
            return b;
          }
          const selected = withoutWaitsForPick(clip);
          const versions =
            target.clip_versions ?? (target.clip ? [target.clip] : []);
          const exists = versions.some((v) => sameMediaRef(v, selected));
          const nextVersions = exists
            ? clearWaitsForPickInVersions(versions, selected)
            : [...versions, selected];
          return patchShot(b, shotId, {
            clip: selected,
            clip_versions: nextVersions
          });
        })
      );
    },

    setShotClipWithEdits: (boardId, shotId, clip, updateEdits) => {
      const currentTarget = get().boards[boardId]?.shots.find(
        (s) => s.id === shotId
      );
      if (currentTarget && getActiveSession(boardId)) {
        const nextEdits = updateEdits(currentTarget.clip_edits ?? []);
        if (
          dispatchLiveOp(
            boardId,
            {
              op: "setShotClip",
              shotId,
              clip: clip as unknown as Extract<
                StoryboardOperation,
                { op: "setShotClip" }
              >["clip"],
              clipEdits: nextEdits as unknown as Extract<
                StoryboardOperation,
                { op: "setShotClip" }
              >["clipEdits"]
            },
            { label: "Set clip with edits" }
          ).handled
        ) {
          return;
        }
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const target = b.shots.find((s) => s.id === shotId);
          if (!target) {
            return b;
          }
          const selected = withoutWaitsForPick(clip);
          const versions =
            target.clip_versions ?? (target.clip ? [target.clip] : []);
          const exists = versions.some((v) => sameMediaRef(v, selected));
          const nextVersions = exists
            ? clearWaitsForPickInVersions(versions, selected)
            : [...versions, selected];
          return patchShot(b, shotId, {
            clip: selected,
            clip_versions: nextVersions,
            clip_edits: updateEdits(target.clip_edits ?? [])
          });
        })
      );
    },

    appendShotKeyframeVersion: (boardId, shotId, keyframe) => {
      if (
        dispatchLiveOp(
          boardId,
          {
            op: "appendShotKeyframeVersion",
            shotId,
            keyframe: keyframe as unknown as Extract<
              StoryboardOperation,
              { op: "appendShotKeyframeVersion" }
            >["keyframe"]
          },
          { label: "Add keyframe version" }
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
          const versions =
            target.keyframe_versions ??
            (target.keyframe ? [target.keyframe] : []);
          if (versions.some((version) => sameMediaRef(version, keyframe))) {
            return null;
          }
          return patchShot(b, shotId, {
            keyframe_versions: [...versions, keyframe]
          });
        })
      );
    },

    appendShotClipVersion: (boardId, shotId, clip) => {
      if (
        dispatchLiveOp(
          boardId,
          {
            op: "appendShotClipVersion",
            shotId,
            clip: clip as unknown as Extract<
              StoryboardOperation,
              { op: "appendShotClipVersion" }
            >["clip"]
          },
          { label: "Add clip version" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(state, boardId, (b) => {
          const target = b.shots.find((s) => s.id === shotId);
          if (!target || !clip.asset_id) {
            return null;
          }
          const versions =
            target.clip_versions ?? (target.clip ? [target.clip] : []);
          if (versions.some((version) => sameMediaRef(version, clip))) {
            return null;
          }
          return patchShot(b, shotId, {
            clip_versions: [...versions, clip]
          });
        })
      );
    },

    acceptKeyframeVersion: (boardId, shotId, versionIndex) => {
      if (
        dispatchLiveOp(boardId, {
          op: "acceptShotKeyframeVersion",
          shotId,
          versionIndex
        }).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(
          state,
          boardId,
          (b) => {
            const target = b.shots.find((s) => s.id === shotId);
            const versions =
              target?.keyframe_versions ??
              (target?.keyframe ? [target.keyframe] : []);
            const keyframe = versions[versionIndex];
            if (!keyframe || !target) {
              return null;
            }
            const status =
              target.status === "keyframe_generating" ||
              target.status === "clip_generating"
                ? target.status
                : target.clip
                  ? "rendered"
                  : "keyframe_ready";
            if (
              target.keyframe &&
              sameMediaRef(keyframe, target.keyframe) &&
              target.status === status
            ) {
              return null;
            }
            return patchShot(b, shotId, {
              keyframe,
              status
            });
          },
          false
        )
      );
    },

    removeKeyframeVersion: (boardId, shotId, versionIndex) => {
      if (
        dispatchLiveOp(
          boardId,
          {
            op: "removeShotVersion",
            shotId,
            mediaKind: "image",
            index: versionIndex
          },
          { label: "Remove keyframe version" }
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
          const versions =
            target.keyframe_versions ??
            (target.keyframe ? [target.keyframe] : []);
          if (
            versionIndex < 0 ||
            versionIndex >= versions.length ||
            versions.length === 0
          ) {
            return null;
          }
          const remaining = versions.filter((_, i) => i !== versionIndex);
          const selectedKeyframe = target.keyframe;
          const selectedIndex = selectedKeyframe
            ? versions.findIndex((v) => sameMediaRef(v, selectedKeyframe))
            : -1;
          const removedSelected = selectedIndex === versionIndex;
          let nextKeyframe: ImageRef | null | undefined;
          if (remaining.length === 0) {
            nextKeyframe = null;
          } else if (removedSelected) {
            const nextIndex = Math.min(versionIndex, remaining.length - 1);
            nextKeyframe = remaining[nextIndex];
          } else {
            nextKeyframe = target.keyframe;
          }
          const patch: Partial<Shot> = {
            keyframe: nextKeyframe ?? null,
            keyframe_versions: remaining
          };
          if (
            remaining.length === 0 &&
            (target.status === "keyframe_ready" || target.status === "approved")
          ) {
            patch.status = "planned";
          } else if (
            remaining.length === 0 &&
            target.status === "failed" &&
            !target.clip
          ) {
            patch.status = "planned";
          }
          return patchShot(b, shotId, patch);
        })
      );
    },

    acceptClipVersion: (boardId, shotId, versionIndex) => {
      if (
        dispatchLiveOp(boardId, {
          op: "acceptShotClipVersion",
          shotId,
          versionIndex
        }).handled
      ) {
        return;
      }
      set((state) =>
        withBoard(
          state,
          boardId,
          (b) => {
            const target = b.shots.find((s) => s.id === shotId);
            const versions =
              target?.clip_versions ?? (target?.clip ? [target.clip] : []);
            const rawClip = versions[versionIndex];
            if (!rawClip || !target) {
              return null;
            }
            const clip = withoutWaitsForPick(rawClip);
            const hadWaitsForPick = Boolean(rawClip.waits_for_pick);
            if (
              target.clip &&
              sameMediaRef(clip, target.clip) &&
              target.status === "rendered" &&
              !target.clip.waits_for_pick &&
              !hadWaitsForPick
            ) {
              return null;
            }
            let nextVersions = clearWaitsForPickInVersions(versions, clip);
            let versionsUpdated = nextVersions !== versions;
            if (
              target.clip &&
              !target.clip.covers &&
              !sameMediaRef(clip, target.clip)
            ) {
              const inferred = inferLegacyCovers(b.shots, target);
              if (inferred) {
                nextVersions = nextVersions.map((version) =>
                  !version.covers &&
                  target.clip &&
                  sameMediaRef(version, target.clip)
                    ? { ...version, covers: inferred }
                    : version
                );
                versionsUpdated = true;
              }
            }
            const effectiveCovers =
              clip.covers && clip.covers.length > 0
                ? clip.covers
                : clip.composed_from?.base_asset_id
                  ? nextVersions.find(
                      (version) =>
                        version.asset_id === clip.composed_from?.base_asset_id
                    )?.covers
                  : clip.take?.from_asset_id
                    ? nextVersions.find(
                        (version) =>
                          version.asset_id === clip.take?.from_asset_id
                      )?.covers
                    : undefined;

            const ownerPatch: Partial<Shot> = { clip, status: "rendered" };
            if (versionsUpdated) {
              ownerPatch.clip_versions = nextVersions;
            }
            if (target.covered_by) {
              ownerPatch.covered_by = null;
            }

            const patches: Array<{ shotId: string; patch: Partial<Shot> }> = [];
            if (effectiveCovers && effectiveCovers.length > 0) {
              for (const entry of clipCoveragePatches(
                b.shots,
                shotId,
                effectiveCovers
              )) {
                if (entry.shotId === shotId) {
                  continue;
                }
                const candidate = b.shots.find((s) => s.id === entry.shotId);
                if (!candidate) {
                  continue;
                }
                const followerPatch: Partial<Shot> = { ...entry.patch };
                if (followerPatch.covered_by) {
                  followerPatch.status = "rendered";
                } else if (
                  followerPatch.covered_by === null &&
                  candidate.status === "rendered" &&
                  !candidate.clip &&
                  !followerPatch.clip
                ) {
                  followerPatch.status = candidate.keyframe
                    ? "keyframe_ready"
                    : "planned";
                }
                patches.push({ shotId: entry.shotId, patch: followerPatch });
              }
            } else {
              for (const candidate of b.shots) {
                if (
                  candidate.id === shotId ||
                  candidate.covered_by?.shot_id !== shotId
                ) {
                  continue;
                }
                const followerPatch: Partial<Shot> = { covered_by: null };
                if (candidate.status === "rendered" && !candidate.clip) {
                  followerPatch.status = candidate.keyframe
                    ? "keyframe_ready"
                    : "planned";
                }
                patches.push({ shotId: candidate.id, patch: followerPatch });
              }
            }

            return patches.reduce(
              (next, { shotId: id, patch }) => patchShot(next, id, patch),
              patchShot(b, shotId, ownerPatch)
            );
          },
          false
        )
      );
    },

    removeClipVersion: (boardId, shotId, versionIndex) => {
      if (
        dispatchLiveOp(
          boardId,
          {
            op: "removeShotVersion",
            shotId,
            mediaKind: "video",
            index: versionIndex
          },
          { label: "Remove clip version" }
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
          const versions =
            target.clip_versions ?? (target.clip ? [target.clip] : []);
          if (
            versionIndex < 0 ||
            versionIndex >= versions.length ||
            versions.length === 0
          ) {
            return null;
          }
          const remaining = versions.filter((_, i) => i !== versionIndex);
          const selectedClip = target.clip;
          const selectedIndex = selectedClip
            ? versions.findIndex((v) => sameMediaRef(v, selectedClip))
            : -1;
          const removedSelected = selectedIndex === versionIndex;
          let nextClip: VideoRef | null | undefined;
          if (remaining.length === 0) {
            nextClip = null;
          } else if (removedSelected) {
            const nextIndex = Math.min(versionIndex, remaining.length - 1);
            nextClip = remaining[nextIndex];
          } else {
            nextClip = target.clip;
          }
          const patch: Partial<Shot> = {
            clip: nextClip ?? null,
            clip_versions: remaining
          };
          if (remaining.length === 0) {
            if (target.status === "rendered") {
              patch.status = target.keyframe ? "keyframe_ready" : "planned";
            } else if (target.status === "failed") {
              patch.status = target.keyframe ? "keyframe_ready" : "planned";
            } else if (target.status === "clip_generating") {
              patch.status = target.keyframe ? "keyframe_ready" : "planned";
            }
          }
          return patchShot(b, shotId, patch);
        })
      );
    }
  };
}
