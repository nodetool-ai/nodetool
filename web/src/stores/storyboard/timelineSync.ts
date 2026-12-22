/**
 * timelineSync — round-trips a revised storyboard shot into its assembled
 * timeline.
 *
 * When a board has been assembled (board.timelineId set) and a shot's clip
 * changes (a re-render lands, or another take is picked), the timeline clips
 * that play that shot's render get the new asset. Which clips those are is
 * decided by `retargetShotSourceClips`, shared with the agent render tools.
 * Uses a get→CAS-update cycle against the persisted document; an editor that
 * has the sequence open picks the change up on next load.
 * Failures are logged, never thrown — a sync miss must not fail the shot.
 */

import { trpcClient } from "../../trpc/client";
import { queryClient } from "../../queryClient";
import { useStoryboardStore } from "./StoryboardStore";
import {
  retargetShotSourceClips,
  type TimelineClip
} from "@nodetool-ai/timeline";
import {
  ApiErrorCode,
  isTRPCErrorWithCode
} from "@nodetool-ai/protocol/api-schemas";

/**
 * Invalidate the cached `timeline.get` query for one sequence. Writes here go
 * through the vanilla `trpcClient`, which never touches the React-Query cache
 * `trpc.timeline.get.useQuery` reads from — without this, a view built on
 * that cache (the "Appears in" chip, startMs after a take swap) keeps
 * rendering the pre-write document until the 30s staleTime lapses.
 */
export function invalidateTimelineGetQuery(id: string): void {
  queryClient.invalidateQueries({
    predicate: (query) => {
      // SAFETY: tRPC's React-Query integration keys queries as
      // [path segments, { input, type }].
      const [path, opts] = query.queryKey as [
        string[] | undefined,
        { input?: unknown } | undefined
      ];
      if (!Array.isArray(path) || path[0] !== "timeline" || path[1] !== "get") {
        return false;
      }
      // SAFETY: the timeline.get input is { id }, per the tRPC router.
      const input = opts?.input as { id?: string } | undefined;
      return input?.id === id;
    }
  });
}

/**
 * The asset a shot plays now. A covered shot holds no clip of its own and
 * plays a window of its owner's. `fallback` stands for a shot the store does
 * not hold.
 */
function selectedClipAsset(
  boardId: string,
  shotId: string,
  fallback: string
): string | null | undefined {
  const shots = useStoryboardStore.getState().getBoard(boardId)?.shots;
  const shot = shots?.find((candidate) => candidate.id === shotId);
  if (!shot) return fallback;
  if (shot.clip) return shot.clip.asset_id;
  const ownerId = shot.covered_by?.shot_id;
  return shots?.find((candidate) => candidate.id === ownerId)?.clip?.asset_id;
}

export async function syncShotClipToTimeline(
  boardId: string,
  shotId: string,
  assetId: string
): Promise<boolean> {
  const board = useStoryboardStore.getState().getBoard(boardId);
  const timelineId = board?.timelineId;
  if (!timelineId) {
    return false;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    // After a lost revision race the selection may have moved on again.
    const activeAssetId =
      attempt > 0 ? selectedClipAsset(boardId, shotId, assetId) : assetId;
    if (!activeAssetId) return false;
    try {
      const sequence = await trpcClient.timeline.get.query({ id: timelineId });
      const clips = sequence.clips;
      const next = retargetShotSourceClips(clips, {
        boardId,
        shotId,
        assetId: activeAssetId
      });
      if (next === clips) {
        return false;
      }
      await trpcClient.timeline.update.mutate({
        id: timelineId,
        baseUpdatedAt: sequence.updatedAt,
        document: {
          tracks: sequence.tracks,
          clips: next,
          markers: sequence.markers ?? []
        }
      });
      invalidateTimelineGetQuery(timelineId);
      return true;
    } catch (err) {
      if (
        attempt < 2 &&
        isTRPCErrorWithCode(err, ApiErrorCode.ALREADY_EXISTS)
      ) {
        continue;
      }
      console.warn(
        `storyboard→timeline sync failed for shot ${shotId}:`,
        err instanceof Error ? err.message : err
      );
      return false;
    }
  }
  return false;
}
