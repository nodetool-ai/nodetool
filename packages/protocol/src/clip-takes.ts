/**
 * Takes: whole renders of the same clip, one after the other.
 *
 * A creator watches a take, writes notes on moments of it and renders the
 * whole clip again. The new take is one more entry in `Shot.clip_versions` and
 * says which take and which notes it came from. Notes stay with the take they
 * were written on.
 *
 * It works the same for a single shot and for the shot that owns a scene clip.
 * All times are seconds from the start of the take.
 */

import {
  type ClipEditMark,
  type ClipShotWindow,
  clipShotWindowAt
} from "./clip-edits.js";
import { describeClipMarks } from "./clip-edit-actions.js";
import type { ClipVersion, Shot } from "./creative.js";

/** What a creator wants changed at one moment of a take. */
export interface TakeNote {
  id: string;
  /** The take this note is on: the asset of a clip version. */
  take_asset_id: string;
  seconds: number;
  text: string;
  /** What was drawn or written on the picture at that moment. */
  marks: ClipEditMark[];
  created_by: "user" | "agent";
}

/** Where a take came from. */
export interface ClipTakeOrigin {
  /** Known before the render starts, so a surface can wait for the take. */
  id: string;
  from_asset_id: string;
  note_ids: string[];
  /** The still the clip starts from, when it was not the shot's own choice. */
  still_asset_id?: string;
  /** The words added to the clip's prompt, as the creator approved them. */
  direction: string;
}

/** Every take of the shot, oldest first. */
export const clipTakesOf = (
  shot: Pick<Shot, "clip" | "clip_versions">
): ClipVersion[] => shot.clip_versions ?? (shot.clip ? [shot.clip] : []);

/** The notes on one take, in playing order. */
export const takeNotesOf = (
  shot: Pick<Shot, "take_notes">,
  takeAssetId: string
): TakeNote[] =>
  (shot.take_notes ?? [])
    .filter((note) => note.take_asset_id === takeAssetId)
    .sort((a, b) => a.seconds - b.seconds);

/** A note without words or marks says nothing. */
export const takeNoteIsEmpty = (note: Pick<TakeNote, "text" | "marks">): boolean =>
  note.text.trim() === "" && note.marks.length === 0;

/**
 * One note in words: the time, the shot that plays there, and where the marks
 * are, for a model that cannot see them.
 */
export const describeTakeNote = (
  note: Pick<TakeNote, "seconds" | "text" | "marks">,
  windows: readonly ClipShotWindow[] = []
): string => {
  const shotId =
    windows.length > 1
      ? clipShotWindowAt(windows, note.seconds)?.shot_id
      : undefined;
  const shot = windows.findIndex((window) => window.shot_id === shotId);
  const at = `At ${note.seconds.toFixed(1)}s${shot >= 0 ? ` (shot ${shot + 1})` : ""}`;
  const where = describeClipMarks(note.marks);
  const text = note.text.trim();
  return `${at}: ${[text, where && `(${where})`].filter(Boolean).join(" ")}`;
};

/**
 * The direction in the creator's own words, for when no language model writes
 * it. The direction of the take that was watched stays, because the new take
 * starts from the clip's prompt and not from that take.
 */
export const plainTakeDirection = (
  notes: readonly Pick<TakeNote, "seconds" | "text" | "marks">[],
  previousDirection = "",
  windows: readonly ClipShotWindow[] = []
): string =>
  [
    previousDirection.trim(),
    ...notes
      .filter((note) => !takeNoteIsEmpty(note))
      .map((note) => describeTakeNote(note, windows))
  ]
    .filter(Boolean)
    .join("\n");

/** The clip's prompt with the take's direction after it. */
export const withTakeDirection = (prompt: string, direction: string): string => {
  const words = direction.trim();
  return words
    ? `${prompt}\n\nDIRECTION FOR THIS TAKE (it wins over the text above):\n${words}`
    : prompt;
};
