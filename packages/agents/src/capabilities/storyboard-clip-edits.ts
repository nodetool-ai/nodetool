/**
 * `edit_storyboard_clip_range`: the headless side of range edits. It follows
 * the rules the storyboard editor follows (`clip-edit-actions.ts` in
 * `@nodetool-ai/protocol`): the selected range (expanded up to the model's
 * minimum duration when needed) goes to a model that edits video, a result
 * never becomes a take of the shot, and keeping composes a new clip version
 * that the original stays beside.
 */

import {
  assertProductionGenerationAllowed,
  awaitsClipEditRun,
  CLIP_EDIT_STOPPED,
  clipEditAwaitsFit,
  clipEditOverlapConflict,
  endedClipEditRun,
  landedClipEditRun,
  overlappingKeptEditIds,
  clipBaseAssetId,
  clipComposeRequest,
  clipCompositionOf,
  clipEditIsCurrent,
  clipEditPrompt,
  clipEditRangeIssue,
  clipEditSlice,
  clipHoldsKeptEdits,
  clipShotWindows,
  keepInList,
  keptClipEdits,
  minClipSeconds,
  newClipEdit,
  overlapsKeptEdit,
  patchClipEdit,
  removeClipEdit,
  type ClipEdit,
  type ClipEditRun,
  type ClipVersion,
  type Shot,
  type VideoRef
} from "@nodetool-ai/protocol";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import type { Storyboard, StoryboardDocument } from "@nodetool-ai/models";
import type { ShotRenderOutcome } from "@nodetool-ai/storyboard";
import type { CapabilityExport, CapabilityRun } from "./types.js";
import { editStoryboardClipRangeSpec } from "./storyboards.specs.js";

type ToolError = { error: string };

/** What the storyboard module lends this capability. */
export interface ClipRangeHost {
  loadBoard: (
    run: CapabilityRun,
    storyboardId: unknown
  ) => Promise<{ row: Storyboard; doc: StoryboardDocument } | ToolError>;
  findShot: (shots: Shot[], target: string) => Shot | undefined;
  patchShot: (
    storyboardId: string,
    shotId: string,
    patch: (shot: Shot) => Shot
  ) => Promise<Shot | ToolError>;
  renderMedia: (
    context: ProcessingContext,
    req: {
      provider: string;
      capability: "video_to_video";
      model: string;
      params: Record<string, unknown>;
    },
    namePrefix: string,
    mime: string,
    requestId: string
  ) => Promise<{ assetId: string; output: unknown } | ToolError>;
  syncTimeline: (
    context: ProcessingContext,
    row: { id: string; timeline_id: string | null },
    outcomes: readonly ShotRenderOutcome[]
  ) => Promise<string[]>;
}

const isError = (value: unknown): value is ToolError =>
  !!value &&
  typeof value === "object" &&
  typeof (value as ToolError).error === "string";

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const STALE = "A new clip replaced the one this edit was made on.";
const MAX_COMPOSE_ATTEMPTS = 3;
const COMPOSE_CONFLICT =
  "Kept edits changed concurrently while composing the clip. Nothing was saved. Retry the call.";

class PatchAbort<T> {
  readonly shot: Shot;
  readonly detail: T;

  constructor(shot: Shot, detail: T) {
    this.shot = shot;
    this.detail = detail;
  }
}

type GuardedPatchResult<T> =
  | { applied: true; shot: Shot }
  | { applied: false; shot: Shot; detail: T }
  | ToolError;

interface SubmittedRange {
  start_seconds: number;
  end_seconds: number;
  expanded: boolean;
}

const submittedRangeOf = (
  range: Pick<ClipEdit, "start_seconds" | "end_seconds">,
  slice: { startSeconds: number; endSeconds: number }
): SubmittedRange => ({
  start_seconds: slice.startSeconds,
  end_seconds: slice.endSeconds,
  expanded:
    Math.abs(slice.startSeconds - range.start_seconds) > 1e-6 ||
    Math.abs(slice.endSeconds - range.end_seconds) > 1e-6
});

interface CompositionInput {
  id: string;
  result_asset_id: string;
  start_seconds: number;
  end_seconds: number;
}

const compositionInputsOf = (
  edits: readonly ClipEdit[],
  baseAssetId: string
): CompositionInput[] =>
  keptClipEdits(edits, baseAssetId).map((candidate) => ({
    id: candidate.id,
    result_asset_id: candidate.result_asset_id ?? "",
    start_seconds: candidate.start_seconds,
    end_seconds: candidate.end_seconds
  }));

const sameCompositionInputs = (
  a: readonly CompositionInput[],
  b: readonly CompositionInput[]
): boolean =>
  a.length === b.length &&
  a.every(
    (entry, index) =>
      entry.id === b[index].id &&
      entry.result_asset_id === b[index].result_asset_id &&
      entry.start_seconds === b[index].start_seconds &&
      entry.end_seconds === b[index].end_seconds
  );

const clipEditInputFingerprint = (candidate: ClipEdit): string =>
  JSON.stringify({
    base_asset_id: candidate.base_asset_id,
    start_seconds: candidate.start_seconds,
    end_seconds: candidate.end_seconds,
    comment: candidate.comment,
    instruction: candidate.instruction ?? null,
    marks: candidate.marks,
    frame_asset_id: candidate.frame_asset_id ?? null,
    send_frame: candidate.send_frame ?? null,
    model: candidate.model
      ? { provider: candidate.model.provider, id: candidate.model.id }
      : null
  });

async function videoBytes(
  context: ProcessingContext,
  assetId: string
): Promise<Uint8Array> {
  const { loadMediaRefBytes } = await import("@nodetool-ai/runtime");
  const bytes = await loadMediaRefBytes(
    { type: "video", asset_id: assetId, uri: `asset://${assetId}` },
    context
  );
  if (!bytes || bytes.length === 0) {
    throw new Error(`Video ${assetId} could not be read back from storage.`);
  }
  return bytes;
}

async function saveVideo(
  context: ProcessingContext,
  name: string,
  bytes: Uint8Array
): Promise<string> {
  const created = await context.createAsset({
    name,
    contentType: "video/mp4",
    content: bytes
  });
  const id = (created as { id?: unknown } | null)?.id;
  if (typeof id !== "string") {
    throw new Error("The video was saved without an asset id.");
  }
  return id;
}

async function clipLength(
  context: ProcessingContext,
  clip: VideoRef,
  baseAssetId: string
): Promise<number> {
  if (clip.duration && clip.duration > 0) {
    return clip.duration;
  }
  const { probeDurationSec } = await import("@nodetool-ai/runtime/media");
  const seconds = await probeDurationSec(
    await videoBytes(context, baseAssetId)
  );
  if (!seconds) {
    throw new Error("The length of the clip could not be read.");
  }
  return seconds;
}

/** The composed clip of a base and the kept edits, stored as a video asset. */
async function composeKept(
  context: ProcessingContext,
  edits: readonly ClipEdit[],
  baseAssetId: string,
  clipSeconds: number
): Promise<string> {
  const { composeClipEdits } = await import(
    "@nodetool-ai/runtime/compose-clip-edits"
  );
  const request = clipComposeRequest(edits, baseAssetId, clipSeconds);
  const results = new Map<
    string,
    { bytes: Uint8Array; rangeSeconds: number }
  >();
  for (const result of request.results) {
    results.set(result.asset_id, {
      bytes: await videoBytes(context, result.asset_id),
      rangeSeconds: result.range_seconds
    });
  }
  const composed = await composeClipEdits({
    base: await videoBytes(context, baseAssetId),
    segments: request.segments,
    results,
    signal: context.signal
  });
  return saveVideo(context, "Edited clip", composed);
}

/** The words for a result made without, or with a dropped, kept edit. */
function overlapWarning(
  edits: readonly ClipEdit[],
  editId: string
): string | undefined {
  const edit = edits.find((candidate) => candidate.id === editId);
  const conflict = edit && clipEditOverlapConflict(edits, edit);
  if (!edit || !conflict) return undefined;
  const parts: string[] = [];
  if (conflict.covers.length > 0) {
    parts.push(
      `Its source did not hold the kept edit(s) ${conflict.covers.join(", ")} on the same range, so it hides their fix.`
    );
  }
  if (conflict.removed.length > 0) {
    parts.push(
      `It still shows the change of the removed edit(s) ${conflict.removed.join(", ")}.`
    );
  }
  parts.push(
    edit.status === "kept"
      ? "Discard it and add it again to fix this."
      : "Run it again before keeping it to fix this."
  );
  return parts.join(" ");
}

const editView = (
  edit: ClipEdit,
  index: number,
  edits: readonly ClipEdit[] = [],
  submittedRange?: SubmittedRange
) => ({
  number: index + 1,
  edit_id: edit.id,
  start_seconds: edit.start_seconds,
  end_seconds: edit.end_seconds,
  ...(submittedRange && { submitted_range: submittedRange }),
  comment: edit.comment,
  ...(edit.instruction && { instruction: edit.instruction }),
  status: edit.status,
  ...(edit.frame_asset_id && { frame_asset_id: edit.frame_asset_id }),
  ...(edit.result_asset_id && { result_asset_id: edit.result_asset_id }),
  ...(edit.failure_reason && { failure_reason: edit.failure_reason }),
  ...(clipEditAwaitsFit(edit) && {
    unfitted_result: "Paid for and not yet fitted. 'run' fits it at no cost."
  }),
  ...(overlapWarning(edits, edit.id) && {
    warning: overlapWarning(edits, edit.id)
  })
});

interface VideoEditModel {
  provider: string;
  model: string;
  tasks: string[];
  durations?: number[];
}

async function videoEditModel(
  context: ProcessingContext,
  provider: string,
  model: string
): Promise<VideoEditModel | ToolError> {
  if (!provider || !model) {
    return {
      error:
        "No video model is set. Pass provider + model (use find_model with capability=video_to_video)."
    };
  }
  const catalog = await (
    await context.getProvider(provider)
  ).getAvailableVideoModels();
  const entry = catalog.find((candidate) => candidate.id === model);
  const tasks = entry?.supportedTasks ?? [];
  if (!tasks.includes("video_to_video")) {
    return {
      error: `${provider}/${model} is not listed as a model that edits video. Use find_model with capability=video_to_video.`
    };
  }
  return { provider, model, tasks, durations: entry?.durations };
}

async function optionalModelMinSeconds(
  context: ProcessingContext,
  provider: string,
  model: string
): Promise<number | null> {
  if (!provider || !model) return null;
  try {
    const resolved = await videoEditModel(context, provider, model);
    return isError(resolved) ? null : minClipSeconds(resolved.durations);
  } catch {
    return null;
  }
}

export const editClipRangeCapability = (
  host: ClipRangeHost
): CapabilityExport => ({
  spec: editStoryboardClipRangeSpec,
  impl: async (run, params) => {
    const context = run.context;
    const board = await host.loadBoard(run, params["storyboard_id"]);
    if (isError(board)) return board;
    const { row, doc } = board;

    const shot = host.findShot(doc.shots, String(params["target"] ?? ""));
    if (!shot) {
      return {
        error: `No shot matches "${String(params["target"])}". Call get_storyboard to list shot ids.`
      };
    }
    const owner = shot.covered_by
      ? doc.shots.find((s) => s.id === shot.covered_by?.shot_id)
      : shot;
    const clip = owner?.clip;
    const base = clipBaseAssetId(clip);
    if (!owner || !clip || !base) {
      return {
        error: "Shot has no clip to edit. Run render_storyboard_clips first."
      };
    }
    const action = text(params["action"]);

    /** Change the edit list of the freshest copy of the owner shot. */
    const writeEdits = (
      update: (edits: readonly ClipEdit[]) => ClipEdit[]
    ): Promise<Shot | ToolError> =>
      host.patchShot(row.id, owner.id, (current) => ({
        ...current,
        clip_edits: update(current.clip_edits ?? [])
      }));

    /**
     * Conditionally patch the owner shot inside the CAS callback.
     * Returning `{ apply: false }` aborts before persisting, avoiding a no-op
     * write and returning an explicit `applied: false` to the caller.
     */
    const tryPatchShot = async <T>(
      patch: (
        current: Shot
      ) => { apply: true; shot: Shot } | { apply: false; detail: T }
    ): Promise<GuardedPatchResult<T>> => {
      const aborted: { current: PatchAbort<T> | null } = { current: null };
      try {
        const saved = await host.patchShot(row.id, owner.id, (current) => {
          aborted.current = null;
          const decision = patch(current);
          if (!decision.apply) {
            aborted.current = new PatchAbort(current, decision.detail);
            throw aborted.current;
          }
          return decision.shot;
        });
        if (aborted.current !== null) {
          return {
            applied: false,
            shot: aborted.current.shot,
            detail: aborted.current.detail
          };
        }
        if (isError(saved)) return saved;
        return { applied: true, shot: saved };
      } catch (error) {
        if (aborted.current !== null && error === aborted.current) {
          return {
            applied: false,
            shot: aborted.current.shot,
            detail: aborted.current.detail
          };
        }
        throw error;
      }
    };

    const freshOwnerOrError = async (): Promise<Shot | ToolError> => {
      const current = await host.loadBoard(run, row.id);
      if (isError(current)) return current;
      const found = current.doc.shots.find((s) => s.id === owner.id);
      if (!found) return { error: "The shot no longer exists." };
      return found;
    };

    const freshBoardShots = async (): Promise<Shot[]> => {
      const current = await host.loadBoard(run, row.id);
      return isError(current) ? [] : current.doc.shots;
    };

    type SelectClipAbort =
      | { kind: "stale_composition" }
      | { kind: "error"; error: string };

    /**
     * Select the clip that matches the latest kept edits and apply keep or
     * discard in the same CAS write. Recomposes (bounded) if another caller
     * changed kept edits concurrently.
     */
    const withComposedClip = (
      current: Shot,
      nextEdits: ClipEdit[],
      hasKept: boolean,
      assetId: string,
      clipSeconds: number
    ): Shot => {
      const versions =
        current.clip_versions ?? (current.clip ? [current.clip] : []);
      const original = versions.find((v) => v.asset_id === base);
      const covers = original?.covers ?? current.clip?.covers;
      const version: ClipVersion = hasKept
        ? {
            type: "video",
            uri: `asset://${assetId}`,
            asset_id: assetId,
            duration: clipSeconds,
            ...(original?.render_inputs && {
              render_inputs: original.render_inputs
            }),
            ...(covers && { covers }),
            composed_from: clipCompositionOf(nextEdits, base)
          }
        : (original ?? {
            type: "video",
            uri: `asset://${assetId}`,
            asset_id: assetId,
            duration: clipSeconds
          });
      return {
        ...current,
        clip_edits: nextEdits,
        clip: version,
        clip_versions: versions.some((v) => v.asset_id === version.asset_id)
          ? versions
          : [...versions, version]
      };
    };

    const selectClip = async (
      mode: "keep" | "discard",
      targetEditId: string,
      clipSeconds: number
    ): Promise<Shot | ToolError> => {
      let snapshot: Shot = owner;
      for (let attempt = 0; attempt < MAX_COMPOSE_ATTEMPTS; attempt++) {
        const snapshotEdits = snapshot.clip_edits ?? [];
        const snapshotEdit = snapshotEdits.find(
          (candidate) => candidate.id === targetEditId
        );
        if (mode === "keep") {
          if (clipBaseAssetId(snapshot.clip) !== base) return { error: STALE };
          if (!snapshotEdit) {
            return { error: "edit_id does not name an edit of this clip." };
          }
          if (
            snapshotEdit.status !== "ready" ||
            !snapshotEdit.result_asset_id
          ) {
            return { error: "Only an edit that is ready can be kept." };
          }
          if (!clipEditIsCurrent(snapshot, snapshotEdit)) {
            return { error: STALE };
          }
        }

        const needsCompose =
          mode === "keep" ||
          Boolean(
            snapshotEdit &&
              snapshotEdit.status === "kept" &&
              clipBaseAssetId(snapshot.clip) === base
          );

        let plannedInputs: CompositionInput[] = [];
        let assetId = base;
        if (needsCompose) {
          const plannedEdits =
            mode === "keep"
              ? keepInList(snapshotEdits, targetEditId)
              : removeClipEdit(snapshotEdits, targetEditId);
          plannedInputs = compositionInputsOf(plannedEdits, base);
          assetId =
            plannedInputs.length > 0
              ? await composeKept(context, plannedEdits, base, clipSeconds)
              : base;
        }

        let updatedClip = false;
        const saved = await tryPatchShot<SelectClipAbort>((current) => {
          updatedClip = false;
          const currentEdits = current.clip_edits ?? [];
          const latest = currentEdits.find(
            (candidate) => candidate.id === targetEditId
          );

          if (mode === "keep") {
            if (clipBaseAssetId(current.clip) !== base) {
              return { apply: false, detail: { kind: "error", error: STALE } };
            }
            if (!latest) {
              return {
                apply: false,
                detail: {
                  kind: "error",
                  error: "edit_id does not name an edit of this clip."
                }
              };
            }
            if (latest.status !== "ready" || !latest.result_asset_id) {
              return {
                apply: false,
                detail: {
                  kind: "error",
                  error: "Only an edit that is ready can be kept."
                }
              };
            }
            if (!clipEditIsCurrent(current, latest)) {
              return { apply: false, detail: { kind: "error", error: STALE } };
            }
            const nextEdits = keepInList(currentEdits, targetEditId);
            const nextInputs = compositionInputsOf(nextEdits, base);
            if (!sameCompositionInputs(plannedInputs, nextInputs)) {
              return { apply: false, detail: { kind: "stale_composition" } };
            }
            updatedClip = true;
            return {
              apply: true,
              shot: withComposedClip(
                current,
                nextEdits,
                nextInputs.length > 0,
                assetId,
                clipSeconds
              )
            };
          }

          const latestNeedsCompose = Boolean(
            latest &&
              latest.status === "kept" &&
              clipBaseAssetId(current.clip) === base
          );
          if (!latestNeedsCompose) {
            return {
              apply: true,
              shot: {
                ...current,
                clip_edits: removeClipEdit(currentEdits, targetEditId)
              }
            };
          }
          if (!needsCompose) {
            return { apply: false, detail: { kind: "stale_composition" } };
          }
          const nextEdits = removeClipEdit(currentEdits, targetEditId);
          const nextInputs = compositionInputsOf(nextEdits, base);
          if (!sameCompositionInputs(plannedInputs, nextInputs)) {
            return { apply: false, detail: { kind: "stale_composition" } };
          }
          updatedClip = true;
          return {
            apply: true,
            shot: withComposedClip(
              current,
              nextEdits,
              nextInputs.length > 0,
              assetId,
              clipSeconds
            )
          };
        });

        if (isError(saved)) return saved;
        if (saved.applied) {
          if (updatedClip) {
            const followers = (await freshBoardShots()).filter(
              (s) => s.id === owner.id || s.covered_by?.shot_id === owner.id
            );
            await host.syncTimeline(
              context,
              row,
              followers.map((s) => ({
                ok: true,
                kind: "clip",
                shotId: s.id,
                assetId
              })) as unknown as ShotRenderOutcome[]
            );
          }
          return saved.shot;
        }
        if (saved.detail.kind === "error") {
          return { error: saved.detail.error };
        }
        snapshot = saved.shot;
      }
      return { error: COMPOSE_CONFLICT };
    };

    try {
      const clipSeconds = await clipLength(context, clip, base);

      if (action === "list") {
        const minSecondsByModel = new Map<string, number | null>();
        const defaultProvider = text(doc.videoModel?.["provider"]);
        const defaultModel = text(doc.videoModel?.["id"]);
        const paramProvider = text(params["provider"]);
        const paramModel = text(params["model"]);
        const minSecondsFor = async (
          candidate: ClipEdit
        ): Promise<number | null> => {
          const provider =
            paramProvider || candidate.model?.provider || defaultProvider;
          const model = paramModel || candidate.model?.id || defaultModel;
          if (!provider || !model) return null;
          const key = `${provider}/${model}`;
          if (!minSecondsByModel.has(key)) {
            minSecondsByModel.set(
              key,
              await optionalModelMinSeconds(context, provider, model)
            );
          }
          return minSecondsByModel.get(key) ?? null;
        };
        const baseEdits = (owner.clip_edits ?? []).filter(
          (candidate) => candidate.base_asset_id === base
        );
        const viewed = [];
        for (let index = 0; index < baseEdits.length; index++) {
          const candidate = baseEdits[index];
          const slice = clipEditSlice(
            candidate,
            clipSeconds,
            await minSecondsFor(candidate)
          );
          viewed.push(
            editView(
              candidate,
              index,
              owner.clip_edits ?? [],
              submittedRangeOf(candidate, slice)
            )
          );
        }
        return {
          shot_id: owner.id,
          clip_seconds: clipSeconds,
          windows: clipShotWindows(doc.shots, owner.id, clipSeconds),
          edits: viewed,
          kept_edits_applied: clipHoldsKeptEdits(clip, owner.clip_edits ?? [])
        };
      }

      if (action === "add") {
        const comment = text(params["comment"]);
        const instruction = text(params["instruction"]);
        if (!comment && !instruction) {
          return { error: "comment or instruction is required." };
        }
        const window = clipShotWindows(doc.shots, owner.id, clipSeconds).find(
          (w) => w.shot_id === shot.id
        );
        const start = num(params["start_seconds"]) ?? window?.start_seconds ?? 0;
        const end =
          num(params["end_seconds"]) ?? window?.end_seconds ?? clipSeconds;
        const issue = clipEditRangeIssue(
          { start_seconds: start, end_seconds: end },
          clipSeconds
        );
        if (issue) return { error: issue };
        const frameAssetId = text(params["frame_asset_id"]);
        if (frameAssetId) {
          const { Asset } = await import("@nodetool-ai/models");
          const frame = await Asset.find(context.userId ?? "", frameAssetId);
          if (!frame?.content_type.startsWith("image/")) {
            return { error: `Image asset ${frameAssetId} was not found.` };
          }
        }
        const { randomUUID } = await import("node:crypto");
        const edit: ClipEdit = {
          ...newClipEdit({
            id: randomUUID(),
            baseAssetId: base,
            startSeconds: start,
            endSeconds: end,
            frameSeconds: (start + end) / 2,
            comment: comment || instruction,
            createdBy: "agent"
          }),
          ...(instruction && { instruction }),
          ...(frameAssetId && { frame_asset_id: frameAssetId })
        };
        const saved = await writeEdits((edits) => [...edits, edit]);
        if (isError(saved)) return saved;
        const minSeconds = await optionalModelMinSeconds(
          context,
          text(params["provider"]) || text(doc.videoModel?.["provider"]),
          text(params["model"]) || text(doc.videoModel?.["id"])
        );
        const submittedRange = submittedRangeOf(
          edit,
          clipEditSlice(edit, clipSeconds, minSeconds)
        );
        const { number: _number, ...added } = editView(
          edit,
          0,
          [],
          submittedRange
        );
        return { ok: true, shot_id: owner.id, ...added };
      }

      const editId = text(params["edit_id"]);
      const edits = owner.clip_edits ?? [];
      const edit = edits.find((candidate) => candidate.id === editId);
      if (!edit) {
        return { error: "edit_id does not name an edit of this clip." };
      }

      if (action === "keep") {
        if (edit.status !== "ready" || !edit.result_asset_id) {
          return { error: "Only an edit that is ready can be kept." };
        }
        if (!clipEditIsCurrent(owner, edit)) return { error: STALE };
        const saved = await selectClip("keep", editId, clipSeconds);
        if (isError(saved)) return saved;
        const warning = overlapWarning(saved.clip_edits ?? [], editId);
        return {
          ok: true,
          shot_id: owner.id,
          edit_id: editId,
          asset_id: saved.clip?.asset_id,
          ...(warning && { warning })
        };
      }

      if (action === "discard") {
        const saved = await selectClip("discard", editId, clipSeconds);
        if (isError(saved)) return saved;
        return { ok: true, shot_id: owner.id, edit_id: editId };
      }

      /**
       * Change the edit only while the run `requestId` is still awaited.
       * Reports `applied: false` without writing when ownership changed.
       */
      const writeRun = (
        requestId: string,
        patch: (current: ClipEdit) => Partial<ClipEdit>
      ): Promise<GuardedPatchResult<"not_awaited">> =>
        tryPatchShot<"not_awaited">((current) => {
          const currentEdits = current.clip_edits ?? [];
          const target = currentEdits.find(
            (candidate) => candidate.id === editId
          );
          if (!awaitsClipEditRun(target, requestId)) {
            return { apply: false, detail: "not_awaited" };
          }
          return {
            apply: true,
            shot: {
              ...current,
              clip_edits: currentEdits.map((candidate) =>
                candidate.id === editId
                  ? { ...candidate, ...patch(candidate) }
                  : candidate
              )
            }
          };
        });

      const editInterruptionKind = (
        currentShot: Shot
      ): "discarded" | "stopped" | "superseded" => {
        const currentEdit = (currentShot.clip_edits ?? []).find(
          (candidate) => candidate.id === editId
        );
        if (!currentEdit) return "discarded";
        if (
          currentEdit.failure_reason === CLIP_EDIT_STOPPED &&
          currentEdit.status !== "rendering"
        ) {
          return "stopped";
        }
        return "superseded";
      };

      const preSubmitAborted = (currentShot: Shot): ToolError => {
        const kind = editInterruptionKind(currentShot);
        if (kind === "discarded") {
          return { error: "The range edit was discarded before submission." };
        }
        if (kind === "stopped") {
          return { error: "The range edit was stopped before submission." };
        }
        return { error: "The range edit was superseded before submission." };
      };

      const unattachedResult = (
        currentShot: Shot,
        rawAssetId: string,
        resultId?: string,
        submittedRange?: SubmittedRange
      ): Record<string, unknown> => {
        const currentEdit = (currentShot.clip_edits ?? []).find(
          (candidate) => candidate.id === editId
        );
        const status = editInterruptionKind(currentShot);
        const reason =
          status === "discarded"
            ? "The edit was discarded before the result could be attached."
            : status === "stopped"
              ? "The edit was stopped before the result could be attached."
              : "The edit was superseded before the result could be attached.";
        return {
          ok: false,
          attached: false,
          shot_id: owner.id,
          edit_id: editId,
          status,
          ...(currentEdit && { current_edit_status: currentEdit.status }),
          raw_asset_id: rawAssetId,
          ...(resultId && { result_asset_id: resultId }),
          ...(submittedRange && { submitted_range: submittedRange }),
          note: `${reason} The generated video remains stored and recoverable.`
        };
      };

      /**
       * Fit the model's answer and land it. The answer is recorded first, so
       * a failed fit is repeated without another paid run.
       */
      const fitAndLand = async (
        activeRun: ClipEditRun,
        rawAssetId: string,
        answer?: Uint8Array,
        submittedRange?: SubmittedRange
      ): Promise<Record<string, unknown>> => {
        const recorded = { ...activeRun, raw_asset_id: rawAssetId };
        const noted = await writeRun(activeRun.request_id, () => ({
          run: recorded
        }));
        if (isError(noted)) {
          return {
            ...noted,
            attached: false,
            raw_asset_id: rawAssetId,
            ...(submittedRange && { submitted_range: submittedRange })
          };
        }
        if (!noted.applied) {
          return unattachedResult(
            noted.shot,
            rawAssetId,
            undefined,
            submittedRange
          );
        }
        const { fitClipEditResult } = await import(
          "@nodetool-ai/runtime/compose-clip-edits"
        );
        const fitted = await fitClipEditResult({
          result: answer ?? (await videoBytes(context, rawAssetId)),
          sliceSeconds: activeRun.slice_seconds,
          offsetSeconds: activeRun.offset_seconds,
          durationSeconds: activeRun.range_seconds,
          signal: context.signal
        });
        const resultId = await saveVideo(context, "Clip edit", fitted);
        // A stopped, discarded or re-ranged edit takes no result.
        const landed = await writeRun(activeRun.request_id, () =>
          landedClipEditRun(recorded, resultId)
        );
        if (isError(landed)) {
          return {
            ...landed,
            attached: false,
            raw_asset_id: rawAssetId,
            result_asset_id: resultId,
            ...(submittedRange && { submitted_range: submittedRange })
          };
        }
        if (!landed.applied) {
          return unattachedResult(
            landed.shot,
            rawAssetId,
            resultId,
            submittedRange
          );
        }
        const current = await freshOwnerOrError();
        if (isError(current)) {
          return {
            ok: false,
            attached: false,
            shot_id: owner.id,
            edit_id: editId,
            status: "discarded",
            raw_asset_id: rawAssetId,
            result_asset_id: resultId,
            ...(submittedRange && { submitted_range: submittedRange }),
            note: `${current.error} The generated video remains stored and recoverable.`
          };
        }
        const currentEdit = (current.clip_edits ?? []).find(
          (candidate) => candidate.id === editId
        );
        if (!currentEdit || currentEdit.result_asset_id !== resultId) {
          return unattachedResult(
            current,
            rawAssetId,
            resultId,
            submittedRange
          );
        }
        const warning = overlapWarning(current.clip_edits ?? [], editId);
        return {
          ok: true,
          attached: true,
          shot_id: owner.id,
          edit_id: editId,
          status: currentEdit.status,
          result_asset_id: resultId,
          ...(submittedRange && { submitted_range: submittedRange }),
          ...(warning && { warning }),
          ...(!clipEditIsCurrent(current, { base_asset_id: base }) && {
            note: STALE
          })
        };
      };

      const fail = async (
        requestId: string,
        reason: string
      ): Promise<ToolError> => {
        await writeRun(requestId, (current) =>
          endedClipEditRun(current, reason)
        );
        return { error: `The range edit failed: ${reason}` };
      };

      if (action === "stop") {
        if (edit.status !== "rendering") {
          return { error: "Only a running edit can be stopped." };
        }
        const targetRequestId = edit.run?.request_id;
        let paidAssetId: string | undefined;
        if (targetRequestId && !edit.run?.raw_asset_id) {
          // The process that ran it may be gone while the render finished.
          const { Prediction } = await import("@nodetool-ai/models");
          const rows = await Prediction.byRequestIds(context.userId ?? "", [
            targetRequestId
          ]);
          const paid = rows.find((r) => r.status === "completed")
            ?.asset_ids?.[0];
          if (paid) {
            paidAssetId = paid;
          } else {
            const { cancelGenerationForUser } = await import(
              "../generation-cancel.js"
            );
            for (const r of rows) {
              await cancelGenerationForUser(
                r.id,
                context.userId ?? "",
                run.store
              );
            }
          }
        }
        const saved = await tryPatchShot<ClipEdit | null>((current) => {
          const currentEdits = current.clip_edits ?? [];
          const latest = currentEdits.find(
            (candidate) => candidate.id === editId
          );
          const matches = targetRequestId
            ? awaitsClipEditRun(latest, targetRequestId)
            : Boolean(latest && latest.status === "rendering" && !latest.run);
          if (!latest || !matches) {
            return { apply: false, detail: latest ?? null };
          }
          const mergedRun =
            latest.run && !latest.run.raw_asset_id && paidAssetId
              ? { ...latest.run, raw_asset_id: paidAssetId }
              : latest.run;
          return {
            apply: true,
            shot: {
              ...current,
              clip_edits: patchClipEdit(
                currentEdits,
                editId,
                endedClipEditRun(
                  { ...latest, run: mergedRun },
                  CLIP_EDIT_STOPPED
                )
              )
            }
          };
        });
        if (isError(saved)) return saved;
        if (!saved.applied) {
          if (!saved.detail) {
            return { error: "The edit was discarded while stopping." };
          }
          if (saved.detail.status === "rendering") {
            return {
              error:
                "The run being stopped has already ended and a newer run is active."
            };
          }
          return { error: "The run being stopped is no longer rendering." };
        }
        const stopped = saved.shot.clip_edits?.find((e) => e.id === editId);
        return {
          ok: true,
          shot_id: owner.id,
          ...(stopped && editView(stopped, 0, saved.shot.clip_edits ?? []))
        };
      }

      if (action !== "run") {
        return {
          error: "action must be list, add, run, stop, keep or discard."
        };
      }

      if (owner.production?.media_strategy === "still_motion_graphics") {
        return {
          error: `Shot ${owner.id} is still_motion_graphics; video revision is forbidden.`
        };
      }
      assertProductionGenerationAllowed(owner.production, "video_to_video");
      if (edit.status === "kept") {
        return { error: "The edit is already kept." };
      }
      if (edit.status === "rendering") {
        return { error: "The edit is already rendering. 'stop' ends it." };
      }
      if (!clipEditIsCurrent(owner, edit)) return { error: STALE };
      const issue = clipEditRangeIssue(edit, clipSeconds);
      if (issue) return { error: issue };
      const unfitted = edit.run;
      if (
        unfitted?.raw_asset_id &&
        clipEditAwaitsFit(edit) &&
        params["render_again"] !== true
      ) {
        const claimedFit = await tryPatchShot<string>((current) => {
          const latestEdits = current.clip_edits ?? [];
          const latest = latestEdits.find(
            (candidate) => candidate.id === editId
          );
          if (!latest) {
            return {
              apply: false,
              detail: "edit_id does not name an edit of this clip."
            };
          }
          if (latest.status === "kept") {
            return { apply: false, detail: "The edit is already kept." };
          }
          if (latest.status === "rendering") {
            return {
              apply: false,
              detail: "The edit is already rendering. 'stop' ends it."
            };
          }
          if (
            clipBaseAssetId(current.clip) !== base ||
            !clipEditIsCurrent(current, latest)
          ) {
            return { apply: false, detail: STALE };
          }
          if (
            !latest.run?.raw_asset_id ||
            latest.run.request_id !== unfitted.request_id ||
            !clipEditAwaitsFit(latest)
          ) {
            return {
              apply: false,
              detail: "The edit no longer awaits fitting."
            };
          }
          return {
            apply: true,
            shot: {
              ...current,
              clip_edits: patchClipEdit(latestEdits, editId, {
                status: "rendering",
                failure_reason: undefined
              })
            }
          };
        });
        if (isError(claimedFit)) return claimedFit;
        if (!claimedFit.applied) return { error: claimedFit.detail };
        const fitEdit = claimedFit.shot.clip_edits?.find(
          (candidate) => candidate.id === editId
        );
        const fitRun = fitEdit?.run;
        if (
          !fitEdit ||
          !fitRun?.raw_asset_id ||
          !awaitsClipEditRun(fitEdit, unfitted.request_id)
        ) {
          return { error: "The edit is already rendering. 'stop' ends it." };
        }
        const sliceStart = fitEdit.start_seconds - fitRun.offset_seconds;
        const submittedRange = submittedRangeOf(fitEdit, {
          startSeconds: sliceStart,
          endSeconds: sliceStart + fitRun.slice_seconds
        });
        try {
          return await fitAndLand(
            fitRun,
            fitRun.raw_asset_id,
            undefined,
            submittedRange
          );
        } catch (error) {
          return fail(
            fitRun.request_id,
            error instanceof Error ? error.message : String(error)
          );
        }
      }
      const prompt = clipEditPrompt(edit);
      if (!prompt) return { error: "The edit does not say what to change." };
      const observedStatus = edit.status;
      const observedResultAssetId = edit.result_asset_id ?? null;
      const observedRequestId = edit.run?.request_id ?? null;
      const observedRawAssetId = edit.run?.raw_asset_id ?? null;
      const observedFailureReason = edit.failure_reason ?? null;
      const observedInputs = clipEditInputFingerprint(edit);
      const model = await videoEditModel(
        context,
        text(params["provider"]) ||
          (edit.model?.provider ?? text(doc.videoModel?.["provider"])),
        text(params["model"]) || (edit.model?.id ?? text(doc.videoModel?.["id"]))
      );
      if (isError(model)) return model;

      const { randomUUID } = await import("node:crypto");
      const requestId = randomUUID();
      interface AcquiredRun {
        edit: ClipEdit;
        slice: {
          startSeconds: number;
          endSeconds: number;
          offsetSeconds: number;
        };
        prompt: string;
        sendFrame: boolean;
        run: ClipEditRun;
      }
      const acquired: { current: AcquiredRun | null } = { current: null };
      // Acquire run ownership conditionally inside the CAS patch so concurrent
      // callers cannot overwrite an active run and double-spend.
      const marked = await tryPatchShot<string>((current) => {
        acquired.current = null;
        if (current.production?.media_strategy === "still_motion_graphics") {
          return {
            apply: false,
            detail: `Shot ${current.id} is still_motion_graphics; video revision is forbidden.`
          };
        }
        assertProductionGenerationAllowed(current.production, "video_to_video");
        const latestEdits = current.clip_edits ?? [];
        const latest = latestEdits.find(
          (candidate) => candidate.id === editId
        );
        if (!latest) {
          return {
            apply: false,
            detail: "edit_id does not name an edit of this clip."
          };
        }
        if (latest.status === "kept") {
          return { apply: false, detail: "The edit is already kept." };
        }
        if (latest.status === "rendering") {
          return {
            apply: false,
            detail: "The edit is already rendering. 'stop' ends it."
          };
        }
        if (
          clipBaseAssetId(current.clip) !== base ||
          !clipEditIsCurrent(current, latest)
        ) {
          return { apply: false, detail: STALE };
        }
        const latestIssue = clipEditRangeIssue(latest, clipSeconds);
        if (latestIssue) {
          return { apply: false, detail: latestIssue };
        }
        if (
          latest.run?.raw_asset_id &&
          clipEditAwaitsFit(latest) &&
          params["render_again"] !== true
        ) {
          return {
            apply: false,
            detail:
              "An earlier paid result awaits fitting. Retry 'run' to fit it at no cost, or pass render_again: true."
          };
        }
        const latestResultAssetId = latest.result_asset_id ?? null;
        if (
          latest.status === "ready" &&
          (observedStatus !== "ready" ||
            latestResultAssetId !== observedResultAssetId)
        ) {
          return {
            apply: false,
            detail:
              "Another run already completed this edit while preparing to render. Inspect the ready result or call 'run' again to rerender."
          };
        }
        if (
          latest.status !== observedStatus ||
          latestResultAssetId !== observedResultAssetId ||
          (latest.run?.request_id ?? null) !== observedRequestId ||
          (latest.run?.raw_asset_id ?? null) !== observedRawAssetId ||
          (latest.failure_reason ?? null) !== observedFailureReason ||
          clipEditInputFingerprint(latest) !== observedInputs
        ) {
          return {
            apply: false,
            detail:
              "The edit changed concurrently while preparing to render. Reload and retry 'run'."
          };
        }
        const latestPrompt = clipEditPrompt(latest);
        if (!latestPrompt) {
          return {
            apply: false,
            detail: "The edit does not say what to change."
          };
        }
        const latestSendFrame =
          model.tasks.includes("video_to_video_reference") &&
          (latest.send_frame ?? true);
        const latestSlice = clipEditSlice(
          latest,
          clipSeconds,
          minClipSeconds(model.durations)
        );
        const latestRun: ClipEditRun = {
          request_id: requestId,
          started_at: new Date().toISOString(),
          source_edit_ids: overlappingKeptEditIds(
            latestEdits,
            base,
            latest,
            editId
          ),
          slice_seconds: latestSlice.endSeconds - latestSlice.startSeconds,
          offset_seconds: latestSlice.offsetSeconds,
          range_seconds: latest.end_seconds - latest.start_seconds
        };
        acquired.current = {
          edit: latest,
          slice: latestSlice,
          prompt: latestPrompt,
          sendFrame: latestSendFrame,
          run: latestRun
        };
        // The earlier result stays until this run lands.
        return {
          apply: true,
          shot: {
            ...current,
            clip_edits: patchClipEdit(latestEdits, editId, {
              status: "rendering",
              model: {
                id: model.model,
                provider: model.provider
              } as ClipEdit["model"],
              send_frame: latestSendFrame,
              run: latestRun,
              failure_reason: undefined
            })
          }
        };
      });
      if (isError(marked)) return marked;
      if (!marked.applied) return { error: marked.detail };
      const claimed = marked.shot.clip_edits?.find(
        (candidate) => candidate.id === editId
      );
      if (!acquired.current || !awaitsClipEditRun(claimed, requestId)) {
        return { error: "The edit is already rendering. 'stop' ends it." };
      }
      const owned = acquired.current;
      const submittedRange = submittedRangeOf(owned.edit, owned.slice);

      try {
        // Over a kept edit the model must see what the clip shows now.
        const acquiredEdits = marked.shot.clip_edits ?? [];
        let sourceAssetId = base;
        if (overlapsKeptEdit(acquiredEdits, base, owned.edit, editId)) {
          sourceAssetId =
            clipHoldsKeptEdits(marked.shot.clip, acquiredEdits) &&
            marked.shot.clip?.asset_id
              ? marked.shot.clip.asset_id
              : await composeKept(context, acquiredEdits, base, clipSeconds);
        }
        const sent = { ...owned.run, source_asset_id: sourceAssetId };
        const noted = await writeRun(requestId, () => ({ run: sent }));
        if (isError(noted)) return fail(requestId, noted.error);
        if (!noted.applied) return preSubmitAborted(noted.shot);
        const { trimVideoWindow } = await import(
          "@nodetool-ai/runtime/trim-video-window"
        );
        const source = await trimVideoWindow(
          await videoBytes(context, sourceAssetId),
          Math.round(owned.slice.startSeconds * 1000),
          Math.round(owned.slice.endSeconds * 1000),
          context.signal
        );
        const referenceId = owned.sendFrame ? owned.edit.frame_asset_id : null;
        let references: Record<string, unknown> = {};
        if (referenceId) {
          const { loadMediaRefBytes } = await import("@nodetool-ai/runtime");
          const image = await loadMediaRefBytes(
            {
              type: "image",
              asset_id: referenceId,
              uri: `asset://${referenceId}`
            },
            context
          );
          if (!image) {
            return fail(requestId, "The approved frame could not be read.");
          }
          references = {
            referenceImages: [image],
            referenceAssetIds: [referenceId]
          };
        }
        const preflight = await freshOwnerOrError();
        if (isError(preflight)) return fail(requestId, preflight.error);
        const preflightEdit = (preflight.clip_edits ?? []).find(
          (candidate) => candidate.id === editId
        );
        if (!awaitsClipEditRun(preflightEdit, requestId)) {
          return preSubmitAborted(preflight);
        }
        const rendered = await host.renderMedia(
          context,
          {
            provider: model.provider,
            capability: "video_to_video",
            model: model.model,
            params: {
              video: source,
              prompt: owned.prompt,
              durationSeconds: owned.run.slice_seconds,
              ...references
            }
          },
          "range-edit-source",
          "video/mp4",
          requestId
        );
        if (isError(rendered)) return fail(requestId, rendered.error);
        return await fitAndLand(
          sent,
          rendered.assetId,
          rendered.output instanceof Uint8Array ? rendered.output : undefined,
          submittedRange
        );
      } catch (error) {
        return fail(
          requestId,
          error instanceof Error ? error.message : String(error)
        );
      }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }
});
