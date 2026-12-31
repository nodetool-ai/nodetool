/**
 * previewSequence — pure mapping from a storyboard board to the in-memory
 * timeline sequence the board-level preview player scrubs.
 *
 * The editor and headless callers share the cut and frame dimensions from
 * `@nodetool-ai/timeline-core`.
 */

import { useMemo } from "react";
import {
  buildStoryboardPreviewTimeline,
  frameSizeForAspect,
  makeSequence,
  type TimelineSequence
} from "@nodetool-ai/timeline-core";
import type { Shot } from "@nodetool-ai/protocol";
import type { StoryboardBoard, StoryboardStore } from "./StoryboardStore.js";

export interface StoryboardPreview {
  sequence: TimelineSequence;
  /** Shots left out: neither a clip nor a keyframe asset to show. */
  skippedShotIds: string[];
  /** Shots shown as a held keyframe still because no clip exists yet. */
  stillShotIds: string[];
  /** Shots with picture in the cut. Audio twins are not shots. */
  shotCount: number;
}

export const previewDimensions = frameSizeForAspect;

const previewClip = (shot: Shot) =>
  shot.clip ?? (shot.covered_by ? undefined : shot.clip_versions?.at(-1));

/**
 * Signature of everything the preview depends on. `TimelineRenderer` restarts
 * playback whenever the `sequence` prop changes identity, so callers memoize on
 * this instead of on the board object, which is replaced on every edit.
 */
export function previewSignature(board: StoryboardBoard | undefined): string {
  if (!board) {
    return "";
  }
  const shots = [...board.shots]
    .sort((a, b) => a.index - b.index)
    .map(
      (s) =>
        // Every input the cut reads: the picture, its length, the shot whose
        // clip covers this one, and how the shot is produced.
        [
          s.id,
          previewClip(s)?.asset_id ?? "",
          previewClip(s)?.duration ?? "",
          s.keyframe?.asset_id ?? s.keyframe?.uri ?? "",
          s.duration_seconds ?? "",
          JSON.stringify(s.covered_by ?? null),
          s.production?.media_strategy ?? "",
          s.graphics?.mode ?? ""
        ].join(":")
    )
    .join("|");
  return `${board.id}@${board.aspectRatio}#${shots}`;
}

/**
 * Build the preview sequence for a board, or null when no shot has a clip or
 * keyframe asset to play.
 */
export function buildPreviewSequence(
  board: StoryboardBoard
): StoryboardPreview | null {
  const built = buildStoryboardPreviewTimeline({
    boardId: board.id,
    shots: board.shots.map((shot) => ({
      ...shot,
      clip: previewClip(shot) ?? null
    }))
  });
  if (built.clips.length === 0) {
    return null;
  }

  const { width, height } = previewDimensions(board.aspectRatio);
  return {
    sequence: makeSequence({
      id: `storyboard-preview-${board.id}`,
      name: board.title || "Storyboard preview",
      fps: 30,
      width,
      height,
      durationMs: built.durationMs,
      tracks: built.tracks,
      clips: built.clips
    }),
    skippedShotIds: built.skippedShotIds,
    stillShotIds: built.stillShotIds,
    shotCount: new Set(
      built.clips
        .filter((clip) => clip.mediaType !== "audio")
        .map((clip) => clip.storyboardShotId ?? clip.id)
    ).size
  };
}

/** Keep the same scene object while changing board text or selecting a shot.
 * The player resets its playback clock for each new sequence identity. */
export function useStoryboardPreview(
  store: StoryboardStore,
  boardId: string,
  enabled: boolean
): StoryboardPreview | null {
  const signature = store((state) => enabled ? previewSignature(state.boards[boardId]) : "");
  return useMemo(() => {
    const board = signature ? store.getState().boards[boardId] : undefined;
    return board ? buildPreviewSequence(board) : null;
  }, [store, boardId, signature]);
}
