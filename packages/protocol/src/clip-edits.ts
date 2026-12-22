/**
 * Clip edits: repairs of a time range inside a rendered clip.
 *
 * A creator pauses a clip, marks what is wrong and says what to change. The
 * range is cut out, changed by a video editing model and put back. The base
 * clip is never overwritten: each edit is a layer on it, and the playable
 * version is composed from the base and the kept edits every time, so quality
 * does not drop with each repair.
 *
 * An edit belongs to one base clip (`base_asset_id`). A new render of the
 * scene has another asset id, so it starts without the old edits.
 *
 * All times are seconds from the start of the base clip. An edit never changes
 * the clip's length, because every covered shot plays a window of it
 * (`Shot.covered_by`).
 */

import type { ClipVersion, Shot, ShotModelRef } from "./creative.js";

/** A mark on the paused frame. Coordinates are fractions of the frame. */
export type ClipEditMark =
  | { kind: "stroke"; points: [number, number][]; text?: string }
  | { kind: "note"; x: number; y: number; text: string };

/**
 * - `open`: a comment, nothing rendered yet;
 * - `rendering`: the range is with the video model;
 * - `ready`: the changed range arrived and waits for a decision;
 * - `kept`: part of the composed clip;
 * - `failed`: the render failed, see `failure_reason`.
 *
 * A discarded edit is removed from the list.
 */
export type ClipEditStatus = "open" | "rendering" | "ready" | "kept" | "failed";

export interface ClipEdit {
  id: string;
  /** The rendered clip this edit is a layer on. */
  base_asset_id: string;
  start_seconds: number;
  end_seconds: number;
  /** The paused frame the marks sit on. Inside the range. */
  frame_seconds: number;
  /** The creator's own words, e.g. "remove this". */
  comment: string;
  marks: ClipEditMark[];
  /** The exact text for the models, written from the comment and the marks. */
  instruction?: string;
  /** The corrected frame the creator approved. */
  frame_asset_id?: string | null;
  /** Whether the approved frame goes to the video model as a reference. */
  send_frame?: boolean;
  model?: ShotModelRef;
  /**
   * The clip the range was cut from: the base, or a composed version when the
   * range overlaps a kept edit.
   */
  source_asset_id?: string;
  /** The changed range alone, exactly as long as the range. */
  result_asset_id?: string | null;
  status: ClipEditStatus;
  /**
   * Why the last run stopped. A `ready` edit can carry it: its earlier result
   * stays when a retry fails.
   */
  failure_reason?: string;
  /**
   * The kept edits the source of `result_asset_id` held where they overlap
   * the range.
   */
  source_edit_ids?: string[];
  /** The request behind a result that has not landed yet. */
  run?: ClipEditRun;
  created_by: "user" | "agent";
}

/**
 * One run of the video model. It is stored on the edit so a run survives a
 * reload, another browser or a killed process.
 */
export interface ClipEditRun {
  /** The RPC request id of the generation. */
  request_id: string;
  /** ISO time the run started. */
  started_at: string;
  /** Set once the source is cut. */
  source_asset_id?: string;
  source_edit_ids: string[];
  /** The slice sent to the model, and where the range sits in it. */
  slice_seconds: number;
  offset_seconds: number;
  range_seconds: number;
  /**
   * The model's answer, paid for and not yet fitted to the range. Fitting it
   * again is free.
   */
  raw_asset_id?: string;
}

/** What a composed clip version was built from. */
export interface ClipComposition {
  base_asset_id: string;
  /** The kept edits in layer order. */
  edit_ids: string[];
}

/** One piece of a composed clip, in playing order. */
export interface ClipEditSegment {
  asset_id: string;
  /** Where the piece starts inside `asset_id`. */
  in_seconds: number;
  duration_seconds: number;
  /** The edit the piece comes from. Null for the base clip. */
  edit_id: string | null;
}

/** One shot's window of the clip it plays from. */
export interface ClipShotWindow {
  shot_id: string;
  start_seconds: number;
  end_seconds: number;
}

/** Shorter leftovers than this are rounding, not picture. */
const EPSILON_SECONDS = 0.001;

/** The clip a version's edits belong to: its base when it is composed. */
export const clipBaseAssetId = (
  clip: Pick<ClipVersion, "asset_id" | "composed_from"> | null | undefined
): string | null => clip?.composed_from?.base_asset_id ?? clip?.asset_id ?? null;

/** The edits on the shot's selected clip, in layer order. */
export const clipEditsOf = (
  shot: Pick<Shot, "clip" | "clip_edits">
): ClipEdit[] => {
  const base = clipBaseAssetId(shot.clip);
  return base
    ? (shot.clip_edits ?? []).filter((edit) => edit.base_asset_id === base)
    : [];
};

/** Why a range cannot be edited, or null. */
export const clipEditRangeIssue = (
  range: Pick<ClipEdit, "start_seconds" | "end_seconds">,
  clipSeconds: number
): string | null => {
  const { start_seconds: start, end_seconds: end } = range;
  if (![start, end, clipSeconds].every(Number.isFinite) || start < 0) {
    return "The range needs a start and an end inside the clip.";
  }
  if (end - start <= EPSILON_SECONDS) {
    return "The range is empty.";
  }
  return end > clipSeconds + EPSILON_SECONDS
    ? "The range ends after the clip."
    : null;
};

/**
 * The pieces that make the composed clip: the base with every kept edit laid
 * over its range. Where two edits overlap, the later one in the list is on
 * top. The pieces always add up to `clipSeconds`.
 */
export function clipEditSegments(
  baseAssetId: string,
  clipSeconds: number,
  edits: readonly ClipEdit[]
): ClipEditSegment[] {
  const layers = edits.filter(
    (edit): edit is ClipEdit & { result_asset_id: string } =>
      edit.base_asset_id === baseAssetId &&
      edit.status === "kept" &&
      Boolean(edit.result_asset_id) &&
      clipEditRangeIssue(edit, clipSeconds) === null
  );
  const topFirst = [...layers].reverse();
  const edges = [
    0,
    clipSeconds,
    ...layers.flatMap((edit) => [
      edit.start_seconds,
      Math.min(edit.end_seconds, clipSeconds)
    ])
  ].sort((a, b) => a - b);

  const segments: ClipEditSegment[] = [];
  for (let i = 1; i < edges.length; i++) {
    const start = edges[i - 1];
    const duration = edges[i] - start;
    if (duration <= EPSILON_SECONDS) {
      continue;
    }
    const middle = start + duration / 2;
    const top = topFirst.find(
      (edit) => edit.start_seconds < middle && middle < edit.end_seconds
    );
    const previous = segments.at(-1);
    if (previous && previous.edit_id === (top?.id ?? null)) {
      previous.duration_seconds += duration;
      continue;
    }
    segments.push({
      asset_id: top?.result_asset_id ?? baseAssetId,
      in_seconds: top ? start - top.start_seconds : start,
      duration_seconds: duration,
      edit_id: top?.id ?? null
    });
  }
  return segments;
}

/**
 * The windows of the shots that play from the owner's clip, in playing order.
 * A shot with a clip of its own has one window over all of it. The owner's
 * window ends where the first covered shot starts.
 */
export function clipShotWindows(
  shots: readonly Pick<Shot, "id" | "covered_by">[],
  ownerShotId: string,
  clipSeconds: number
): ClipShotWindow[] {
  const covered = shots
    .flatMap((shot) => {
      const start = shot.covered_by?.start_seconds ?? 0;
      return shot.covered_by?.shot_id === ownerShotId && shot.id !== ownerShotId
        ? [{ id: shot.id, start, end: shot.covered_by.end_seconds }]
        : [];
    })
    .sort((a, b) => a.start - b.start);
  const windows: ClipShotWindow[] = [
    {
      shot_id: ownerShotId,
      start_seconds: 0,
      end_seconds: Math.min(covered[0]?.start ?? clipSeconds, clipSeconds)
    }
  ];
  covered.forEach((shot, index) => {
    windows.push({
      shot_id: shot.id,
      start_seconds: shot.start,
      end_seconds: Math.min(
        shot.end ?? covered[index + 1]?.start ?? clipSeconds,
        clipSeconds
      )
    });
  });
  return windows;
}

/** The window playing at `seconds`. A new edit's range starts as this one. */
export const clipShotWindowAt = (
  windows: readonly ClipShotWindow[],
  seconds: number
): ClipShotWindow | null =>
  windows.find(
    (window) => window.start_seconds <= seconds && seconds < window.end_seconds
  ) ??
  windows.at(-1) ??
  null;
