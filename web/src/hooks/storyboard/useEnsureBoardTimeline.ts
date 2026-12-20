/**
 * useEnsureBoardTimeline
 *
 * Creates and links a persisted timeline sequence for a storyboard on the fly
 * (without opening a separate tab) so the storyboard's Cut tab always has a
 * real editable timeline behind it.
 *
 * When the board already has rendered stills or clips, they populate the cut
 * via {@link buildTimelineDocument}. When the board only has planned shots or
 * beats, draft placeholder clips populate the Shots track so pacing and
 * structure are immediately editable on the timeline.
 */

import { useCallback, useState } from "react";
import { DEFAULT_BEAT_DURATION_SECONDS } from "@nodetool-ai/protocol";
import {
  frameSizeForAspect,
  makeClip,
  makeTrack,
  type TimelineClip,
  type TimelineTrack
} from "@nodetool-ai/timeline";
import {
  ApiErrorCode,
  isTRPCErrorWithCode
} from "@nodetool-ai/protocol/api-schemas";

import { trpcClient } from "../../trpc/client";
import {
  useStoryboardStore,
  type StoryboardBoard
} from "../../stores/storyboard/StoryboardStore";
import {
  useWorkspaceTabsStore,
  LOOSE_PROJECT_ID
} from "../../stores/WorkspaceTabsStore";
import { buildTimelineDocument } from "../../components/storyboard/assembleTimeline";
import { invalidateTimelineGetQuery } from "../../stores/storyboard/timelineSync";
import { linkedScriptId } from "../../lib/scriptStoryboardLink";
import { loadLinkedScript } from "../../lib/linkedAssembly";
import {
  mergeIntoSequence,
  stampBoardProvenance
} from "../../lib/assembledSequenceMerge";
import { newDocumentId } from "../../lib/newDocumentId";

const DEFAULT_PLANNED_SHOT_MS = 3000;
const SYNC_ATTEMPTS = 3;

/** Module-level dedupe map so concurrent mounts never create two timelines. */
const inflightCreates = new Map<string, Promise<string>>();
/** Last board signature written to each `(boardId, timelineId)` pair. */
const lastSyncedSignatures = new Map<string, string>();

const syncKey = (boardId: string, timelineId: string): string =>
  `${boardId}:${timelineId}`;

/**
 * Compact signature of every board field that affects its linked timeline cut:
 * shots, beats, aspect ratio, narration and music prompt. Used to trigger live
 * timeline sync whenever the beat sheet or board changes.
 */
export function boardTimelineSyncSignature(
  board: StoryboardBoard | undefined
): string {
  if (!board) {
    return "";
  }
  const shots = [...board.shots]
    .sort((a, b) => a.index - b.index)
    .map((s) =>
      [
        s.id,
        s.index,
        s.slug ?? "",
        s.action,
        s.duration_seconds ?? "",
        s.clip?.asset_id ?? "",
        s.clip?.duration ?? "",
        s.keyframe?.asset_id ?? s.keyframe?.uri ?? "",
        JSON.stringify(s.covered_by ?? null),
        s.production?.media_strategy ?? "",
        s.graphics?.mode ?? ""
      ].join(":")
    )
    .join("|");
  const beats = (board.beats ?? [])
    .map((b) =>
      [b.id, b.label, b.line, b.duration_seconds ?? "", b.shot_id ?? ""].join(
        ":"
      )
    )
    .join("|");
  return [
    board.id,
    board.aspectRatio,
    board.screenplay?.narration ?? "",
    board.screenplay?.music_prompt ?? "",
    shots,
    beats
  ].join("#");
}

export function getLastSyncedTimelineSignature(
  boardId: string,
  timelineId: string
): string | undefined {
  return lastSyncedSignatures.get(syncKey(boardId, timelineId));
}

export function resetSyncedTimelineSignatures(): void {
  lastSyncedSignatures.clear();
}

export interface InitialBoardTimeline {
  tracks: TimelineTrack[];
  clips: TimelineClip[];
  durationMs: number;
  usedRenderedMedia: boolean;
}

export function buildInitialBoardTimeline(
  board: StoryboardBoard,
  script?: Awaited<ReturnType<typeof loadLinkedScript>> | null
): InitialBoardTimeline {
  const assembled = buildTimelineDocument(board, script);
  if (assembled.durationMs > 0) {
    return {
      tracks: assembled.tracks,
      clips: stampBoardProvenance(assembled.clips, board.id),
      durationMs: assembled.durationMs,
      usedRenderedMedia: true
    };
  }

  const shotTrack = makeTrack({ type: "video", name: "Shots", index: 0 });
  const tracks: TimelineTrack[] = [shotTrack];
  const clips: TimelineClip[] = [];
  let cursorMs = 0;

  if (board.shots.length > 0) {
    const ordered = [...board.shots].sort((a, b) => a.index - b.index);
    for (const shot of ordered) {
      const durationMs =
        typeof shot.duration_seconds === "number" &&
        Number.isFinite(shot.duration_seconds) &&
        shot.duration_seconds > 0
          ? Math.round(shot.duration_seconds * 1000)
          : DEFAULT_PLANNED_SHOT_MS;
      clips.push(
        makeClip({
          trackId: shotTrack.id,
          name: shot.slug?.trim() || `Shot ${shot.index + 1}`,
          startMs: cursorMs,
          durationMs,
          mediaType: "video",
          sourceType: "generated",
          bindingKind: "text-to-video",
          prompt: shot.action || undefined,
          status: "draft",
          storyboardBoardId: board.id,
          storyboardShotId: shot.id,
          versions: []
        })
      );
      cursorMs += durationMs;
    }
  } else if ((board.beats?.length ?? 0) > 0) {
    for (const beat of board.beats ?? []) {
      const durationMs =
        typeof beat.duration_seconds === "number" &&
        Number.isFinite(beat.duration_seconds) &&
        beat.duration_seconds > 0
          ? Math.round(beat.duration_seconds * 1000)
          : DEFAULT_BEAT_DURATION_SECONDS * 1000;
      clips.push(
        makeClip({
          trackId: shotTrack.id,
          name: beat.label.trim() || "Beat",
          startMs: cursorMs,
          durationMs,
          mediaType: "video",
          sourceType: "generated",
          bindingKind: "text-to-video",
          prompt: beat.line || undefined,
          status: "draft",
          storyboardBoardId: board.id,
          versions: []
        })
      );
      cursorMs += durationMs;
    }
  }

  return {
    tracks,
    clips: stampBoardProvenance(clips, board.id),
    durationMs: cursorMs,
    usedRenderedMedia: false
  };
}

async function resolveProjectId(boardId: string): Promise<string> {
  const ownerTab = useWorkspaceTabsStore
    .getState()
    .tabs.find((tab) => tab.type === "storyboard" && tab.ref === boardId);
  if (ownerTab?.projectId) {
    return ownerTab.projectId;
  }
  try {
    const remote = await trpcClient.storyboards.get.query({ id: boardId });
    return remote.projectId ?? LOOSE_PROJECT_ID;
  } catch {
    return LOOSE_PROJECT_ID;
  }
}

async function createAndLinkTimeline(boardId: string): Promise<string> {
  const board = useStoryboardStore.getState().getBoard(boardId);
  if (!board) {
    throw new Error(`No storyboard board "${boardId}".`);
  }
  if (board.timelineId) {
    return board.timelineId;
  }

  const projectId = await resolveProjectId(boardId);
  const scriptId = linkedScriptId(board);
  const script = scriptId ? await loadLinkedScript(scriptId) : null;
  const initial = buildInitialBoardTimeline(board, script);
  const name = board.title.trim() || "Storyboard cut";
  const { width, height } = frameSizeForAspect(board.aspectRatio);

  const sequence = await trpcClient.timeline.create.mutate({
    id: newDocumentId(),
    name,
    width,
    height,
    projectId
  });

  try {
    await trpcClient.timeline.update.mutate({
      id: sequence.id,
      durationMs: initial.durationMs,
      document: {
        tracks: initial.tracks,
        clips: initial.clips,
        markers: []
      }
    });
  } catch (err) {
    await trpcClient.timeline.delete
      .mutate({ id: sequence.id })
      .catch(() => undefined);
    throw err;
  }

  invalidateTimelineGetQuery(sequence.id);
  lastSyncedSignatures.set(
    syncKey(boardId, sequence.id),
    boardTimelineSyncSignature(board)
  );
  useStoryboardStore.getState().setTimelineLink(boardId, sequence.id);
  return sequence.id;
}

export interface UseEnsureBoardTimelineResult {
  ensureTimeline: (boardId: string) => Promise<string>;
  syncBoardIntoTimeline: (boardId: string) => Promise<boolean>;
  creating: boolean;
  syncing: boolean;
  error: string | null;
}

export const useEnsureBoardTimeline = (): UseEnsureBoardTimelineResult => {
  const [creating, setCreating] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ensureTimeline = useCallback(async (boardId: string): Promise<string> => {
    const existing = useStoryboardStore.getState().getBoard(boardId)?.timelineId;
    if (existing) {
      return existing;
    }

    let pending = inflightCreates.get(boardId);
    if (!pending) {
      pending = createAndLinkTimeline(boardId).finally(() => {
        if (inflightCreates.get(boardId) === pending) {
          inflightCreates.delete(boardId);
        }
      });
      inflightCreates.set(boardId, pending);
    }

    setError(null);
    setCreating(true);
    try {
      return await pending;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Could not create timeline.";
      setError(message);
      throw err;
    } finally {
      setCreating(false);
    }
  }, []);

  const syncBoardIntoTimeline = useCallback(
    async (boardId: string): Promise<boolean> => {
      const board = useStoryboardStore.getState().getBoard(boardId);
      const timelineId = board?.timelineId;
      if (!board || !timelineId) {
        return false;
      }

      setError(null);
      setSyncing(true);
      try {
        const signatureBeforeSync = boardTimelineSyncSignature(board);
        const scriptId = linkedScriptId(board);
        const script = scriptId ? await loadLinkedScript(scriptId) : null;
        const initial = buildInitialBoardTimeline(board, script);
        const { width, height } = frameSizeForAspect(board.aspectRatio);

        let sequence = await trpcClient.timeline.get.query({ id: timelineId });
        let wrote = false;
        for (let attempt = 1; ; attempt++) {
          const merged = mergeIntoSequence(
            { tracks: initial.tracks, clips: initial.clips },
            {
              tracks: sequence.tracks,
              clips: sequence.clips,
              storyboardMaterializations: sequence.storyboardMaterializations
            },
            { boardId, scriptId: scriptId ?? null }
          );
          const nextDurationMs = merged.clips.reduce(
            (end, clip) => Math.max(end, clip.startMs + clip.durationMs),
            initial.durationMs
          );
          const nextDoc = { ...merged, markers: sequence.markers ?? [] };
          const unchanged =
            sequence.width === width &&
            sequence.height === height &&
            sequence.durationMs === nextDurationMs &&
            JSON.stringify(sequence.tracks) ===
              JSON.stringify(nextDoc.tracks) &&
            JSON.stringify(sequence.clips) === JSON.stringify(nextDoc.clips);
          if (unchanged) {
            break;
          }
          try {
            await trpcClient.timeline.update.mutate({
              id: timelineId,
              baseUpdatedAt: sequence.updatedAt,
              width,
              height,
              durationMs: nextDurationMs,
              document: nextDoc
            });
            wrote = true;
            break;
          } catch (err) {
            if (
              attempt >= SYNC_ATTEMPTS ||
              !isTRPCErrorWithCode(err, ApiErrorCode.ALREADY_EXISTS)
            ) {
              throw err;
            }
            sequence = await trpcClient.timeline.get.query({ id: timelineId });
          }
        }
        lastSyncedSignatures.set(
          syncKey(boardId, timelineId),
          signatureBeforeSync
        );
        if (wrote) {
          invalidateTimelineGetQuery(timelineId);
        }
        return true;
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : "Could not sync storyboard into timeline.";
        setError(message);
        return false;
      } finally {
        setSyncing(false);
      }
    },
    []
  );

  return {
    ensureTimeline,
    syncBoardIntoTimeline,
    creating,
    syncing,
    error
  };
};

export default useEnsureBoardTimeline;
