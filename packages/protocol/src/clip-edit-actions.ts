/**
 * The rules of a range edit's life, shared by the storyboard editor and the
 * headless agent tool: what is sent to the video model, which clip it is cut
 * from, and how a kept edit changes the list. The types and the composition
 * math are in `clip-edits.ts`. Everything here is pure.
 */

import type { ClipVersion, Shot } from "./creative.js";
import {
  clipBaseAssetId,
  clipEditSegments,
  type ClipComposition,
  type ClipEdit,
  type ClipEditMark,
  type ClipEditSegment
} from "./clip-edits.js";

type Range = Pick<ClipEdit, "start_seconds" | "end_seconds">;

export const newClipEdit = (input: {
  id: string;
  baseAssetId: string;
  startSeconds: number;
  endSeconds: number;
  frameSeconds: number;
  comment?: string;
  marks?: ClipEditMark[];
  createdBy: ClipEdit["created_by"];
}): ClipEdit => ({
  id: input.id,
  base_asset_id: input.baseAssetId,
  start_seconds: input.startSeconds,
  end_seconds: input.endSeconds,
  frame_seconds: Math.min(
    Math.max(input.frameSeconds, input.startSeconds),
    input.endSeconds
  ),
  comment: input.comment ?? "",
  marks: input.marks ?? [],
  status: "open",
  created_by: input.createdBy
});

export const patchClipEdit = (
  edits: readonly ClipEdit[],
  editId: string,
  patch: Partial<ClipEdit>
): ClipEdit[] =>
  edits.map((edit) => (edit.id === editId ? { ...edit, ...patch } : edit));

export const removeClipEdit = (
  edits: readonly ClipEdit[],
  editId: string
): ClipEdit[] => edits.filter((edit) => edit.id !== editId);

/** The kept edits of a base clip, in layer order. */
export const keptClipEdits = (
  edits: readonly ClipEdit[],
  baseAssetId: string
): ClipEdit[] =>
  edits.filter(
    (edit) =>
      edit.base_asset_id === baseAssetId &&
      edit.status === "kept" &&
      Boolean(edit.result_asset_id)
  );

/**
 * The list after `editId` is kept. It moves to the end, which puts it on top:
 * where it overlaps an older kept edit it was cut from a clip holding that
 * edit, so it must cover it.
 */
export const keepInList = (
  edits: readonly ClipEdit[],
  editId: string
): ClipEdit[] => {
  const target = edits.find((edit) => edit.id === editId);
  return target
    ? [...removeClipEdit(edits, editId), { ...target, status: "kept" }]
    : [...edits];
};

const overlaps = (a: Range, b: Range): boolean =>
  a.start_seconds < b.end_seconds && b.start_seconds < a.end_seconds;

/** Whether a slice must be cut from a composed clip, not from the base. */
export const overlapsKeptEdit = (
  edits: readonly ClipEdit[],
  baseAssetId: string,
  range: Range,
  editId: string
): boolean =>
  keptClipEdits(edits, baseAssetId).some(
    (edit) => edit.id !== editId && overlaps(edit, range)
  );

export const clipCompositionOf = (
  edits: readonly ClipEdit[],
  baseAssetId: string
): ClipComposition => ({
  base_asset_id: baseAssetId,
  edit_ids: keptClipEdits(edits, baseAssetId).map((edit) => edit.id)
});

/** Whether the selected clip holds exactly the kept edits of its base. */
export const clipHoldsKeptEdits = (
  clip: Pick<ClipVersion, "asset_id" | "composed_from"> | null | undefined,
  edits: readonly ClipEdit[]
): boolean => {
  const base = clipBaseAssetId(clip);
  if (!base) {
    return false;
  }
  const kept = keptClipEdits(edits, base).map((edit) => edit.id);
  const held = clip?.composed_from?.edit_ids ?? [];
  return (
    kept.length === held.length && kept.every((id, i) => held[i] === id)
  );
};

/** What composing the kept edits needs: the pieces and each result's length. */
export const clipComposeRequest = (
  edits: readonly ClipEdit[],
  baseAssetId: string,
  clipSeconds: number
): {
  segments: ClipEditSegment[];
  results: { asset_id: string; range_seconds: number }[];
} => {
  const segments = clipEditSegments(baseAssetId, clipSeconds, edits);
  const used = new Set(segments.map((segment) => segment.edit_id));
  return {
    segments,
    results: keptClipEdits(edits, baseAssetId).flatMap((edit) =>
      used.has(edit.id) && edit.result_asset_id
        ? [
            {
              asset_id: edit.result_asset_id,
              range_seconds: edit.end_seconds - edit.start_seconds
            }
          ]
        : []
    )
  };
};

/**
 * The shortest video a model states it makes, or null when its catalog entry
 * lists no durations.
 */
export const minClipSeconds = (
  durations: readonly number[] | null | undefined
): number | null => {
  const valid = (durations ?? []).filter((value) => value > 0);
  return valid.length > 0 ? Math.min(...valid) : null;
};

/**
 * The stretch sent to the video model for a range: the range itself, or a
 * longer one around it when the model needs at least `minSeconds`. It never
 * leaves the clip.
 */
export const clipEditSlice = (
  range: Range,
  clipSeconds: number,
  minSeconds: number | null = null
): { startSeconds: number; endSeconds: number; offsetSeconds: number } => {
  const length = range.end_seconds - range.start_seconds;
  const wanted = Math.min(Math.max(length, minSeconds ?? 0), clipSeconds);
  const start = Math.max(
    0,
    Math.min(
      range.start_seconds - (wanted - length) / 2,
      clipSeconds - wanted
    )
  );
  return {
    startSeconds: start,
    endSeconds: Math.min(clipSeconds, start + wanted),
    offsetSeconds: range.start_seconds - start
  };
};

const position = (x: number, y: number): string => {
  const column = x < 1 / 3 ? "left" : x > 2 / 3 ? "right" : "";
  const row = y < 1 / 3 ? "upper" : y > 2 / 3 ? "lower" : "";
  const where = [row, column].filter(Boolean).join(" ");
  return where ? `the ${where} part` : "the middle";
};

/** Where the marks are, in words, for a model that cannot see them. */
export const describeClipMarks = (marks: readonly ClipEditMark[]): string =>
  marks
    .map((mark) => {
      if (mark.kind === "note") {
        return `a note "${mark.text}" at ${position(mark.x, mark.y)} of the frame`;
      }
      if (mark.points.length === 0) {
        return "";
      }
      const xs = mark.points.map(([x]) => x);
      const ys = mark.points.map(([, y]) => y);
      const x = (Math.min(...xs) + Math.max(...xs)) / 2;
      const y = (Math.min(...ys) + Math.max(...ys)) / 2;
      const text = mark.text ? ` labelled "${mark.text}"` : "";
      return `a marked area${text} in ${position(x, y)} of the frame`;
    })
    .filter(Boolean)
    .join("; ");

/**
 * The text for the image and video models: the written instruction, or the
 * creator's own words with where the marks are.
 */
export const clipEditPrompt = (
  edit: Pick<ClipEdit, "comment" | "marks" | "instruction">
): string => {
  const written = edit.instruction?.trim();
  if (written) {
    return written;
  }
  const where = describeClipMarks(edit.marks);
  const comment = edit.comment.trim();
  if (!where) {
    return comment;
  }
  const notes = edit.marks
    .flatMap((mark) => (mark.text ? [mark.text] : []))
    .join(" ");
  return `${comment || notes}\nThe change concerns ${where}. Leave everything else as it is.`.trim();
};

/** Whether the shot's selected clip still comes from the edit's base. */
export const clipEditIsCurrent = (
  shot: Pick<Shot, "clip">,
  edit: Pick<ClipEdit, "base_asset_id">
): boolean => clipBaseAssetId(shot.clip) === edit.base_asset_id;
