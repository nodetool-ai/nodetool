/**
 * What a creator does with a shot's range edits (`Shot.clip_edits`): add,
 * change, fix one frame, run, keep and discard. The rules shared with the
 * headless tool are in `@nodetool-ai/protocol` (`clip-edit-actions.ts`).
 */

import {
  assertProductionGenerationAllowed,
  awaitsClipEditRun,
  CLIP_EDIT_STOPPED,
  clipEditAwaitsFit,
  endedClipEditRun,
  overlappingKeptEditIds,
  clipBaseAssetId,
  clipComposeRequest,
  clipCompositionOf,
  clipEditIsCurrent,
  clipEditPrompt,
  clipEditRangeIssue,
  clipEditSlice,
  clipHoldsKeptEdits,
  keepInList,
  keptClipEdits,
  minClipSeconds,
  newClipEdit,
  overlapsKeptEdit,
  patchClipEdit,
  removeClipEdit,
  type ClipEdit,
  type ClipEditMark,
  type ClipEditRun,
  type ClipVersion,
  type Shot,
  type ShotModelRef
} from "@nodetool-ai/protocol";
import {
  createMediaEditRequest,
  createMediaEditSourceContext,
  mediaEditGenerateMediaData
} from "@nodetool-ai/timeline";

import { trpcClient } from "../../trpc/client";
import { rpcRequest } from "../../lib/websocket/rpcRequest";
import { flushStoryboardSave } from "../../hooks/storyboard/storyboardSaveRegistry";
import useGlobalChatStore from "../GlobalChatStore";
import { useStoryboardStore } from "./StoryboardStore";
import { syncShotClipToTimeline } from "./timelineSync";
import {
  bumpFrameCancelEpoch,
  cancelClipEditJobs,
  clearClipEditFrame,
  currentFrameCancelEpoch,
  fitClipEditRun,
  sameFrameProposalInputs,
  startClipEditJob,
  useClipEditJobStore
} from "./ClipEditJobStore";

export interface ClipEditTarget {
  boardId: string;
  /** The shot that owns the clip. */
  shotId: string;
}

const shotOf = ({ boardId, shotId }: ClipEditTarget): Shot => {
  const shot = useStoryboardStore
    .getState()
    .getBoard(boardId)
    ?.shots.find((candidate) => candidate.id === shotId);
  if (!shot) {
    throw new Error("This shot no longer exists.");
  }
  return shot;
};

const editOf = (target: ClipEditTarget, editId: string): ClipEdit => {
  const edit = shotOf(target).clip_edits?.find((e) => e.id === editId);
  if (!edit) {
    throw new Error("This edit no longer exists.");
  }
  return edit;
};

const writeEdits = (
  { boardId, shotId }: ClipEditTarget,
  update: (edits: readonly ClipEdit[]) => ClipEdit[]
): void =>
  useStoryboardStore.getState().setShotClipEdits(boardId, shotId, update);

export const addClipEdit = (
  target: ClipEditTarget,
  input: {
    startSeconds: number;
    endSeconds: number;
    frameSeconds: number;
    comment?: string;
    marks?: ClipEditMark[];
  }
): string => {
  const base = clipBaseAssetId(shotOf(target).clip);
  if (!base) {
    throw new Error("This shot has no clip to edit.");
  }
  const id = crypto.randomUUID();
  writeEdits(target, (edits) => [
    ...edits,
    newClipEdit({
      ...input,
      id,
      baseAssetId: base,
      createdBy: "user"
    })
  ]);
  return id;
};

export type ClipEditChange = Partial<
  Pick<
    ClipEdit,
    | "start_seconds"
    | "end_seconds"
    | "frame_seconds"
    | "comment"
    | "marks"
    | "send_frame"
  >
>;

/** The request the server may still be working on for an edit. */
const pendingRunId = (edit: ClipEdit): string | undefined =>
  edit.status === "rendering" && !edit.run?.raw_asset_id
    ? edit.run?.request_id
    : undefined;

/**
 * Change an edit that is not kept. A new range or new words make the earlier
 * result or the earlier instruction and frame out of date.
 */
export const changeClipEdit = (
  target: ClipEditTarget,
  editId: string,
  change: ClipEditChange
): void => {
  const edit = editOf(target, editId);
  if (edit.status === "kept") {
    return;
  }
  const differs = <K extends keyof ClipEditChange>(key: K): boolean =>
    change[key] !== undefined && change[key] !== edit[key];
  const rangeChanged = differs("start_seconds") || differs("end_seconds");
  const pictureChanged = differs("frame_seconds") || differs("marks");
  const wordsChanged = differs("comment");
  const patch: Partial<ClipEdit> = { ...change };
  if (wordsChanged || pictureChanged) {
    // An answer not yet fitted belongs to the old words.
    if (clipEditAwaitsFit(edit)) {
      patch.run = undefined;
    }
    patch.instruction = undefined;
    patch.frame_asset_id = null;
    cancelClipEditJobs(editId, "frame");
    clearClipEditFrame(editId);
  }
  if (rangeChanged) {
    patch.status = "open";
    patch.result_asset_id = null;
    patch.source_edit_ids = undefined;
    patch.run = undefined;
    patch.failure_reason = undefined;
    cancelClipEditJobs(editId, "video", pendingRunId(edit));
  }
  writeEdits(target, (edits) => patchClipEdit(edits, editId, patch));
};

// ── The fix of one frame ─────────────────────────────────────────────────────

const INSTRUCTION_SYSTEM_PROMPT =
  "You write one instruction for an image and video editing model. The picture is a frame of a clip with marks a reviewer drew on it: strokes and notes in bright color. Say what to change, naming the marked thing by what it is and where it is. Never mention the marks, circles or notes themselves. Ask to leave everything else as it is. Answer with the instruction only, in one or two sentences.";

/**
 * Write the edit's instruction from the comment and the marked frame. The
 * marked picture goes to the language model only. Without a model, or when it
 * cannot read pictures, the creator's words and the place of the marks stand.
 */
export const writeClipEditInstruction = async (
  target: ClipEditTarget,
  editId: string,
  markedFrameDataUrl: string,
  signal?: AbortSignal
): Promise<void> => {
  const edit = editOf(target, editId);
  const model =
    useStoryboardStore.getState().getBoard(target.boardId)?.directorModel ??
    useGlobalChatStore.getState().selectedModel;
  if (!model?.provider || !model.id) {
    return;
  }
  let instruction = "";
  try {
    const answer = await rpcRequest(
      "generate_text",
      {
        provider: model.provider,
        model: model.id,
        system: INSTRUCTION_SYSTEM_PROMPT,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: `The reviewer says: ${clipEditPrompt({ ...edit, instruction: undefined })}`
              },
              {
                type: "image_url",
                image: { type: "image", uri: markedFrameDataUrl }
              }
            ]
          }
        ],
        max_tokens: 300
      },
      60_000,
      signal
    );
    instruction =
      typeof answer.text === "string" ? answer.text.trim() : "";
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    console.warn("Range edit: no instruction from the model.", error);
  }
  if (instruction) {
    writeEdits(target, (edits) =>
      patchClipEdit(edits, editId, { instruction })
    );
  }
};

/** Run an image edit on the clean frame; the result waits for approval. */
export const proposeClipEditFrame = async (
  target: ClipEditTarget,
  editId: string,
  input: { cleanFrameAssetId: string; model: ShotModelRef }
): Promise<void> => {
  const shot = shotOf(target);
  assertProductionGenerationAllowed(shot.production, "image_to_image");
  const edit = editOf(target, editId);
  if (edit.status === "kept" || !clipEditIsCurrent(shot, edit)) {
    return;
  }
  const proposalEpoch = bumpFrameCancelEpoch(editId);
  const saved = await flushStoryboardSave(target.boardId);
  if (!saved.ok) {
    throw new Error(saved.error || "Could not save storyboard before rendering.");
  }
  // Re-verify against live state after the async save flush so an edit
  // discarded, skipped, superseded, or mutated while saving never dispatches
  // paid frame generation.
  if (currentFrameCancelEpoch(editId) !== proposalEpoch) {
    return;
  }
  const liveBoard = useStoryboardStore.getState().getBoard(target.boardId);
  const liveShot = liveBoard?.shots.find(
    (candidate) => candidate.id === target.shotId
  );
  const liveEdit = liveShot?.clip_edits?.find(
    (candidate) => candidate.id === editId
  );
  if (
    !liveShot ||
    !liveEdit ||
    liveEdit.status === "kept" ||
    !clipEditIsCurrent(liveShot, liveEdit) ||
    !sameFrameProposalInputs(liveEdit, edit)
  ) {
    return;
  }
  // Re-verify production restrictions after the async save flush in case
  // protected inputs were attached while the save was pending.
  assertProductionGenerationAllowed(liveShot.production, "image_to_image");
  await startClipEditJob(
    {
      requestId: crypto.randomUUID(),
      boardId: target.boardId,
      shotId: target.shotId,
      editId,
      step: "frame",
      editSnapshot: liveEdit,
      boardSaved: saved.updatedAt !== null
    },
    {
      mode: "image_edit",
      provider: input.model.provider,
      model: input.model.id,
      prompt: clipEditPrompt(liveEdit),
      source_asset_id: input.cleanFrameAssetId,
      aspect_ratio: liveBoard?.aspectRatio ?? "16:9",
      variations: 1
    }
  );
};

export const approveClipEditFrame = (
  target: ClipEditTarget,
  editId: string
): void => {
  const frame = useClipEditJobStore.getState().proposals[editId];
  if (!frame) {
    return;
  }
  writeEdits(target, (edits) =>
    patchClipEdit(edits, editId, { frame_asset_id: frame })
  );
  clearClipEditFrame(editId);
};

export const skipClipEditFrame = (
  target: ClipEditTarget,
  editId: string
): void => {
  cancelClipEditJobs(editId, "frame");
  clearClipEditFrame(editId);
  writeEdits(target, (edits) =>
    patchClipEdit(edits, editId, { frame_asset_id: null })
  );
};

// ── Composing ────────────────────────────────────────────────────────────────

const composeClip = async (
  target: ClipEditTarget,
  edits: readonly ClipEdit[],
  baseAssetId: string,
  clipSeconds: number
): Promise<string> => {
  const request = clipComposeRequest(edits, baseAssetId, clipSeconds);
  const composed = await trpcClient.storyboards.composeClip.mutate({
    storyboardId: target.boardId,
    baseAssetId,
    ...request
  });
  return composed.assetId;
};

const videoVersion = (
  shot: Shot,
  assetId: string
): ClipVersion | undefined =>
  (shot.clip_versions ?? (shot.clip ? [shot.clip] : [])).find(
    (version) => version.asset_id === assetId
  );

const sameKeptEdits = (
  left: readonly ClipEdit[],
  right: readonly ClipEdit[],
  baseAssetId: string
): boolean => {
  const a = keptClipEdits(left, baseAssetId);
  const b = keptClipEdits(right, baseAssetId);
  return (
    a.length === b.length &&
    a.every(
      (edit, index) =>
        edit.id === b[index].id &&
        edit.result_asset_id === b[index].result_asset_id &&
        edit.start_seconds === b[index].start_seconds &&
        edit.end_seconds === b[index].end_seconds
    )
  );
};

/**
 * Select the clip that holds `edits`: the base when none is kept, otherwise a
 * new composed version. Does nothing when a new render replaced the base or
 * when the kept-edit inputs changed while composing.
 * Returns whether the clip now matches.
 */
const selectComposedClip = async (
  target: ClipEditTarget,
  edits: readonly ClipEdit[],
  baseAssetId: string,
  clipSeconds: number,
  updateEdits?: (currentEdits: readonly ClipEdit[]) => ClipEdit[]
): Promise<boolean> => {
  const hasKept = keptClipEdits(edits, baseAssetId).length > 0;
  const assetId = hasKept
    ? await composeClip(target, edits, baseAssetId, clipSeconds)
    : baseAssetId;
  const shot = shotOf(target);
  if (clipBaseAssetId(shot.clip) !== baseAssetId) {
    return false;
  }
  const latestNext = updateEdits
    ? updateEdits(shot.clip_edits ?? [])
    : (shot.clip_edits ?? []);
  if (!sameKeptEdits(edits, latestNext, baseAssetId)) {
    return false;
  }
  const base = videoVersion(shot, baseAssetId);
  const clip: ClipVersion = hasKept
    ? {
        type: "video",
        uri: `asset://${assetId}`,
        asset_id: assetId,
        duration: clipSeconds,
        ...(base?.render_inputs && { render_inputs: base.render_inputs }),
        ...(base?.covers && { covers: base.covers }),
        composed_from: clipCompositionOf(edits, baseAssetId)
      }
    : (base ?? {
        type: "video",
        uri: `asset://${assetId}`,
        asset_id: assetId,
        duration: clipSeconds
      });
  if (updateEdits) {
    useStoryboardStore
      .getState()
      .setShotClipWithEdits(target.boardId, target.shotId, clip, updateEdits);
  } else {
    useStoryboardStore
      .getState()
      .setShotClip(target.boardId, target.shotId, clip);
  }
  // An assembled cut follows the owner and every shot that plays a window of
  // its clip.
  const shots =
    useStoryboardStore.getState().getBoard(target.boardId)?.shots ?? [];
  for (const candidate of shots) {
    if (
      candidate.id === target.shotId ||
      candidate.covered_by?.shot_id === target.shotId
    ) {
      await syncShotClipToTimeline(target.boardId, candidate.id, assetId);
    }
  }
  return true;
};

/** Keep and discard change the composed clip, so they run one at a time. */
const queues = new Map<string, Promise<unknown>>();
const inTurn = <T>(
  target: ClipEditTarget,
  run: () => Promise<T>
): Promise<T> => {
  const key = `${target.boardId}:${target.shotId}`;
  const next = (queues.get(key) ?? Promise.resolve()).then(run, run);
  queues.set(
    key,
    next.catch(() => undefined)
  );
  return next;
};

export const keepClipEdit = (
  target: ClipEditTarget,
  editId: string,
  clipSeconds: number
): Promise<void> =>
  inTurn(target, async () => {
    const edit = editOf(target, editId);
    if (edit.status !== "ready" || !edit.result_asset_id) {
      return;
    }
    if (!clipEditIsCurrent(shotOf(target), edit)) {
      throw new Error("A new clip replaced the one this edit was made on.");
    }
    const next = keepInList(shotOf(target).clip_edits ?? [], editId);
    await selectComposedClip(
      target,
      next,
      edit.base_asset_id,
      clipSeconds,
      (edits) => keepInList(edits, editId)
    );
  });

export const discardClipEdit = (
  target: ClipEditTarget,
  editId: string,
  clipSeconds: number
): Promise<void> =>
  inTurn(target, async () => {
    const edit = editOf(target, editId);
    cancelClipEditJobs(editId, undefined, pendingRunId(edit));
    clearClipEditFrame(editId);
    if (edit.status === "kept" && clipEditIsCurrent(shotOf(target), edit)) {
      const rest = removeClipEdit(shotOf(target).clip_edits ?? [], editId);
      const applied = await selectComposedClip(
        target,
        rest,
        edit.base_asset_id,
        clipSeconds,
        (edits) => removeClipEdit(edits, editId)
      );
      if (applied) {
        return;
      }
    }
    writeEdits(target, (edits) => removeClipEdit(edits, editId));
  });

/** Put the kept edits back into the clip after the selection moved off them. */
export const applyKeptClipEdits = (
  target: ClipEditTarget,
  clipSeconds: number
): Promise<void> =>
  inTurn(target, async () => {
    const shot = shotOf(target);
    const base = clipBaseAssetId(shot.clip);
    if (base && !clipHoldsKeptEdits(shot.clip, shot.clip_edits ?? [])) {
      await selectComposedClip(
        target,
        shot.clip_edits ?? [],
        base,
        clipSeconds
      );
    }
  });

// ── The video edit of a range ────────────────────────────────────────────────

export interface ClipEditVideoModel {
  id: string;
  provider: string;
  name?: string;
  supported_tasks?: string[] | null;
  durations?: number[] | null;
}

export const runClipEdit = async (
  target: ClipEditTarget,
  editId: string,
  input: { clipSeconds: number; model: ClipEditVideoModel; sendFrame?: boolean }
): Promise<void> => {
  const { clipSeconds, model } = input;
  const shot = shotOf(target);
  assertProductionGenerationAllowed(shot.production, "video_to_video");
  const edit = editOf(target, editId);
  if (!clipEditIsCurrent(shot, edit)) {
    throw new Error("A new clip replaced the one this edit was made on.");
  }
  const issue = clipEditRangeIssue(edit, clipSeconds);
  if (issue) {
    throw new Error(issue);
  }
  const prompt = clipEditPrompt(edit);
  if (!prompt) {
    throw new Error("Say what to change first.");
  }
  if (!model.supported_tasks?.includes("video_to_video")) {
    throw new Error("Choose a model that edits video.");
  }
  if (edit.status === "rendering" || edit.status === "kept") {
    return;
  }
  const takesFrame = model.supported_tasks.includes("video_to_video_reference");
  const sendFrame = takesFrame && (input.sendFrame ?? edit.send_frame ?? true);
  const modelRef: ShotModelRef = {
    id: model.id,
    provider: model.provider,
    ...(model.name && { name: model.name })
  };
  const requestId = crypto.randomUUID();
  const slice = clipEditSlice(
    edit,
    clipSeconds,
    minClipSeconds(model.durations)
  );
  const run: ClipEditRun = {
    request_id: requestId,
    started_at: new Date().toISOString(),
    source_edit_ids: overlappingKeptEditIds(
      shot.clip_edits ?? [],
      edit.base_asset_id,
      edit,
      editId
    ),
    slice_seconds: slice.endSeconds - slice.startSeconds,
    offset_seconds: slice.offsetSeconds,
    range_seconds: edit.end_seconds - edit.start_seconds
  };
  const priorResultAssetId = edit.result_asset_id ?? null;
  const priorFailureReason = edit.failure_reason;
  // The earlier result stays until this run lands.
  writeEdits(target, (edits) =>
    patchClipEdit(edits, editId, {
      status: "rendering",
      model: modelRef,
      send_frame: sendFrame,
      run,
      failure_reason: undefined
    })
  );
  // Stopped, discarded or given a new range while the source was composed.
  const awaited = (): boolean =>
    awaitsClipEditRun(
      shotOf(target).clip_edits?.find((e) => e.id === editId),
      requestId
    );
  try {
    const edits = shotOf(target).clip_edits ?? [];
    let sourceAssetId = edit.base_asset_id;
    // Over a kept edit the model must see what the clip shows now.
    if (overlapsKeptEdit(edits, edit.base_asset_id, edit, editId)) {
      sourceAssetId =
        clipHoldsKeptEdits(shot.clip, edits) && shot.clip?.asset_id
          ? shot.clip.asset_id
          : await composeClip(
              target,
              edits,
              edit.base_asset_id,
              clipSeconds
            );
    }
    const window = {
      startMs: Math.round(slice.startSeconds * 1000),
      endMs: Math.round(slice.endSeconds * 1000)
    };
    const source = createMediaEditSourceContext({
      sequenceId: target.boardId,
      clipId: editId,
      sourceAssetId,
      sourceStartMs: window.startMs,
      sourceEndMs: window.endMs,
      timelineStartMs: window.startMs,
      timelineDurationMs: window.endMs - window.startMs,
      speedMultiplier: 1
    });
    if (!source.ok) {
      throw new Error(source.error);
    }
    const data = mediaEditGenerateMediaData(
      createMediaEditRequest({
        sourceContext: source.context,
        instruction: prompt,
        provider: model.provider,
        model: model.id,
        ...(sendFrame &&
          edit.frame_asset_id && {
            referenceAssetIds: [edit.frame_asset_id]
          })
      })
    );
    if (!awaited()) {
      return;
    }
    const runWithSource: ClipEditRun = {
      ...run,
      source_asset_id: sourceAssetId
    };
    writeEdits(target, (list) =>
      patchClipEdit(list, editId, {
        run: runWithSource
      })
    );
    // Flush the board before spending credits so the run identity reaches
    // persistent storage, while also saving full recovery metadata in the job.
    const saved = await flushStoryboardSave(target.boardId);
    if (!saved.ok) {
      throw new Error(
        saved.error || "Could not save storyboard before rendering."
      );
    }
    if (!awaited()) {
      return;
    }
    const latestShot = shotOf(target);
    assertProductionGenerationAllowed(latestShot.production, "video_to_video");
    const latestEdit = latestShot.clip_edits?.find((e) => e.id === editId);
    await startClipEditJob(
      {
        requestId,
        boardId: target.boardId,
        shotId: target.shotId,
        editId,
        step: "video",
        run: runWithSource,
        model: modelRef,
        sendFrame,
        baseAssetId: edit.base_asset_id,
        range: {
          startSeconds: edit.start_seconds,
          endSeconds: edit.end_seconds
        },
        priorResultAssetId,
        priorFailureReason,
        ...(latestEdit && { editSnapshot: latestEdit }),
        boardSaved: saved.updatedAt !== null
      },
      data
    );
  } catch (error) {
    if (awaited()) {
      writeEdits(target, (list) =>
        patchClipEdit(
          list,
          editId,
          endedClipEditRun(
            editOf(target, editId),
            error instanceof Error ? error.message : String(error)
          )
        )
      );
    }
    throw error;
  }
};

/** Stop a running edit. An earlier result stays. */
export const stopClipEdit = (target: ClipEditTarget, editId: string): void => {
  const edit = editOf(target, editId);
  if (edit.status !== "rendering") {
    return;
  }
  cancelClipEditJobs(editId, "video", pendingRunId(edit));
  writeEdits(target, (edits) =>
    patchClipEdit(edits, editId, endedClipEditRun(edit, CLIP_EDIT_STOPPED))
  );
};

/**
 * Fit a paid answer that could not be fitted before. It costs nothing: no
 * model runs.
 */
export const finishClipEdit = async (
  target: ClipEditTarget,
  editId: string
): Promise<void> => {
  const edit = editOf(target, editId);
  const run = edit.run;
  if (!run?.raw_asset_id || !clipEditAwaitsFit(edit)) {
    return;
  }
  writeEdits(target, (edits) =>
    patchClipEdit(edits, editId, {
      status: "rendering",
      failure_reason: undefined
    })
  );
  await fitClipEditRun(
    { ...target, editId },
    run.request_id,
    run.raw_asset_id
  );
};
