/**
 * The range edits of one clip and what can be done with them, for the editor.
 */

import { useMemo } from "react";
import {
  clipEditsOf,
  clipHoldsKeptEdits,
  type ClipEdit,
  type Shot
} from "@nodetool-ai/protocol";

import { useStoryboardStore } from "../../../stores/storyboard/StoryboardStore";
import { useClipEditJobStore } from "../../../stores/storyboard/ClipEditJobStore";
import {
  addClipEdit,
  applyKeptClipEdits,
  approveClipEditFrame,
  changeClipEdit,
  discardClipEdit,
  finishClipEdit,
  keepClipEdit,
  proposeClipEditFrame,
  runClipEdit,
  skipClipEditFrame,
  stopClipEdit,
  writeClipEditInstruction,
  type ClipEditTarget
} from "../../../stores/storyboard/clipEditActions";

const NO_SHOTS: Shot[] = [];

export interface ClipEdits {
  shot: Shot | undefined;
  shots: Shot[];
  /** The edits on the selected clip, in layer order. */
  edits: ClipEdit[];
  /** How many edits belong to an earlier clip of this shot. */
  earlierCount: number;
  /** Whether the selected clip holds exactly the kept edits. */
  keptApplied: boolean;
  /** editId → a fixed frame waiting for a decision. */
  proposals: Record<string, string>;
  frameErrors: Record<string, string>;
  /** Edits whose frame fix is running. */
  fixingFrame: ReadonlySet<string>;
  target: ClipEditTarget;
}

export const useClipEdits = (boardId: string, shotId: string): ClipEdits => {
  const shots = useStoryboardStore(
    (state) => state.boards[boardId]?.shots ?? NO_SHOTS
  );
  const shot = shots.find((candidate) => candidate.id === shotId);
  const proposals = useClipEditJobStore((state) => state.proposals);
  const frameErrors = useClipEditJobStore((state) => state.frameErrors);
  const jobs = useClipEditJobStore((state) => state.jobs);

  const edits = useMemo(() => (shot ? clipEditsOf(shot) : []), [shot]);
  const fixingFrame = useMemo(
    () =>
      new Set(
        Object.values(jobs)
          .filter((job) => job.step === "frame")
          .map((job) => job.editId)
      ),
    [jobs]
  );
  const target = useMemo(() => ({ boardId, shotId }), [boardId, shotId]);

  return {
    shot,
    shots,
    edits,
    earlierCount: (shot?.clip_edits?.length ?? 0) - edits.length,
    keptApplied: shot ? clipHoldsKeptEdits(shot.clip, edits) : true,
    proposals,
    frameErrors,
    fixingFrame,
    target
  };
};

export const clipEditActions = {
  add: addClipEdit,
  change: changeClipEdit,
  writeInstruction: writeClipEditInstruction,
  proposeFrame: proposeClipEditFrame,
  approveFrame: approveClipEditFrame,
  skipFrame: skipClipEditFrame,
  run: runClipEdit,
  finish: finishClipEdit,
  stop: stopClipEdit,
  keep: keepClipEdit,
  discard: discardClipEdit,
  applyKept: applyKeptClipEdits
};
