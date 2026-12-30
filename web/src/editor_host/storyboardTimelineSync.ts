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

import { trpcClient } from "../trpc/client";
import { queryClient } from "../queryClient";
import { useStoryboardStore } from "./storyboard/StoryboardStore";
import {
  layoutShot,
  retargetShotSourceClips,
  shotSources,
  type RetargetShotSourceWindow,
  type ShotSource
} from "@nodetool-ai/timeline";
import type { Shot } from "@nodetool-ai/protocol";
import {
  ApiErrorCode,
  isTRPCErrorWithCode
} from "@nodetool-ai/protocol/api-schemas";

export interface SyncShotClipOptions {
  sourceWindow?: RetargetShotSourceWindow | null;
}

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

function sourceWindowFromResolved(
  shot: Shot,
  source: ShotSource
): RetargetShotSourceWindow | null | undefined {
  if (source.windowMs !== null) {
    if (source.availableMs !== null && source.availableMs > 0) {
      return {
        startSeconds: source.inPointMs / 1000,
        endSeconds: (source.inPointMs + source.availableMs) / 1000
      };
    }
  }
  if (shot.covered_by) {
    const layout = layoutShot(shot, source);
    if (
      layout.inPointMs !== undefined &&
      layout.outPointMs !== undefined &&
      layout.outPointMs > layout.inPointMs
    ) {
      return {
        startSeconds: layout.inPointMs / 1000,
        endSeconds: layout.outPointMs / 1000
      };
    }
  }
  if (source.availableMs !== null && source.availableMs > 0) {
    return {
      startSeconds: source.inPointMs / 1000,
      endSeconds: (source.inPointMs + source.availableMs) / 1000
    };
  }
  // Standalone clip with no known duration: explicitly clear any stale bounded
  // window left from an earlier scene or coverage clip.
  return source.sourceShotId === shot.id &&
    source.windowMs === null &&
    source.inPointMs === 0
    ? null
    : undefined;
}

/**
 * The asset and source window a shot plays now. A covered shot holds no clip
 * of its own and plays a window of its owner's. `fallbackAssetId` stands for a
 * shot the store does not hold.
 */
function selectedShotTarget(
  boardId: string,
  shotId: string,
  fallbackAssetId: string,
  fallbackWindow?: RetargetShotSourceWindow | null
): { assetId: string; sourceWindow?: RetargetShotSourceWindow | null } | null {
  const shots = useStoryboardStore.getState().getBoard(boardId)?.shots;
  const shot = shots?.find((candidate) => candidate.id === shotId);
  if (!shots || !shot) {
    return fallbackWindow !== undefined
      ? { assetId: fallbackAssetId, sourceWindow: fallbackWindow }
      : { assetId: fallbackAssetId };
  }
  const source = shotSources(shots).get(shotId) ?? null;
  if (!source) {
    return null;
  }
  const resolvedWindow = sourceWindowFromResolved(shot, source);
  const sourceWindow =
    resolvedWindow !== undefined
      ? resolvedWindow
      : source.assetId === fallbackAssetId
        ? fallbackWindow
        : undefined;
  return sourceWindow !== undefined
    ? { assetId: source.assetId, sourceWindow }
    : { assetId: source.assetId };
}

/** Serialize timeline mutations per board so rapid selections never interleave. */
const boardSyncQueues = new Map<string, Promise<unknown>>();

export async function syncShotClipToTimeline(
  boardId: string,
  shotId: string,
  assetId: string,
  options?: SyncShotClipOptions
): Promise<boolean> {
  const initialBoard = useStoryboardStore.getState().getBoard(boardId);
  if (!initialBoard?.timelineId) {
    return false;
  }

  const run = async (): Promise<boolean> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const timelineId = useStoryboardStore
        .getState()
        .getBoard(boardId)?.timelineId;
      if (!timelineId) {
        return false;
      }
      // Always read the latest selection, including on the first attempt, so a
      // queued stale sync cannot commit an earlier pick over a newer one.
      const target = selectedShotTarget(
        boardId,
        shotId,
        assetId,
        options?.sourceWindow
      );
      if (!target) {
        return false;
      }
      try {
        const sequence = await trpcClient.timeline.get.query({
          id: timelineId
        });
        const freshTarget = selectedShotTarget(
          boardId,
          shotId,
          assetId,
          options?.sourceWindow
        );
        if (!freshTarget) {
          return false;
        }
        const clips = sequence.clips;
        const retargetInput: {
          boardId: string;
          shotId: string;
          assetId: string;
          sourceWindow?: RetargetShotSourceWindow | null;
        } = {
          boardId,
          shotId,
          assetId: freshTarget.assetId
        };
        if (freshTarget.sourceWindow !== undefined) {
          retargetInput.sourceWindow = freshTarget.sourceWindow;
        }
        const next = retargetShotSourceClips(clips, retargetInput);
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
  };

  const previous = boardSyncQueues.get(boardId);
  const current = previous ? previous.then(run, run) : run();
  const cleanup = (): void => {
    if (boardSyncQueues.get(boardId) === tail) {
      boardSyncQueues.delete(boardId);
    }
  };
  const tail = current.then(cleanup, cleanup);
  boardSyncQueues.set(boardId, tail);
  return current;
}
