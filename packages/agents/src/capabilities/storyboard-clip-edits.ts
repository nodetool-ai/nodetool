/**
 * `edit_storyboard_clip_range`: the headless side of range edits. It follows
 * the rules the storyboard editor follows (`clip-edit-actions.ts` in
 * `@nodetool-ai/protocol`): only the range goes to a model that edits video,
 * a result never becomes a take of the shot, and keeping composes a new clip
 * version that the original stays beside.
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
  edits: readonly ClipEdit[] = []
) => ({
  number: index + 1,
  edit_id: edit.id,
  start_seconds: edit.start_seconds,
  end_seconds: edit.end_seconds,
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

    const freshOwner = async (): Promise<Shot> => {
      const current = await host.loadBoard(run, row.id);
      if (isError(current)) throw new Error(current.error);
      const found = current.doc.shots.find((s) => s.id === owner.id);
      if (!found) throw new Error("The shot no longer exists.");
      return found;
    };

    /**
     * Select the clip that holds `edits` and apply `update` to the list in
     * the same write. A base replaced by a new render is left alone.
     */
    const selectClip = async (
      edits: readonly ClipEdit[],
      clipSeconds: number,
      update: (current: readonly ClipEdit[]) => ClipEdit[]
    ): Promise<Shot | ToolError> => {
      const kept = keptClipEdits(edits, base).length > 0;
      const assetId = kept
        ? await composeKept(context, edits, base, clipSeconds)
        : base;
      let selected = false;
      const saved = await host.patchShot(row.id, owner.id, (current) => {
        const next = {
          ...current,
          clip_edits: update(current.clip_edits ?? [])
        };
        selected = clipBaseAssetId(current.clip) === base;
        if (!selected) return next;
        const versions =
          current.clip_versions ?? (current.clip ? [current.clip] : []);
        const original = versions.find((v) => v.asset_id === base);
        const version: ClipVersion = kept
          ? {
              type: "video",
              uri: `asset://${assetId}`,
              asset_id: assetId,
              duration: clipSeconds,
              ...(original?.render_inputs && {
                render_inputs: original.render_inputs
              }),
              composed_from: clipCompositionOf(edits, base)
            }
          : (original ?? {
              type: "video",
              uri: `asset://${assetId}`,
              asset_id: assetId,
              duration: clipSeconds
            });
        return {
          ...next,
          clip: version,
          clip_versions: versions.some((v) => v.asset_id === version.asset_id)
            ? versions
            : [...versions, version]
        };
      });
      if (selected && !isError(saved)) {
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
      return saved;
    };

    const freshBoardShots = async (): Promise<Shot[]> => {
      const current = await host.loadBoard(run, row.id);
      return isError(current) ? [] : current.doc.shots;
    };

    try {
      const clipSeconds = await clipLength(context, clip, base);

      if (action === "list") {
        return {
          shot_id: owner.id,
          clip_seconds: clipSeconds,
          windows: clipShotWindows(doc.shots, owner.id, clipSeconds),
          edits: (owner.clip_edits ?? [])
            .filter((edit) => edit.base_asset_id === base)
            .map((edit, index) =>
              editView(edit, index, owner.clip_edits ?? [])
            ),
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
        const { number: _number, ...added } = editView(edit, 0);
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
        const saved = await selectClip(
          keepInList(edits, editId),
          clipSeconds,
          (current) => keepInList(current, editId)
        );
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
        const drop = (current: readonly ClipEdit[]) =>
          removeClipEdit(current, editId);
        const saved =
          edit.status === "kept" && clipEditIsCurrent(owner, edit)
            ? await selectClip(drop(edits), clipSeconds, drop)
            : await writeEdits(drop);
        if (isError(saved)) return saved;
        return { ok: true, shot_id: owner.id, edit_id: editId };
      }

      /** Change the edit only while the run `requestId` is the one awaited. */
      const writeRun = (
        requestId: string,
        patch: (current: ClipEdit) => Partial<ClipEdit>
      ): Promise<Shot | ToolError> =>
        writeEdits((current) =>
          current.map((candidate) =>
            candidate.id === editId &&
            awaitsClipEditRun(candidate, requestId)
              ? { ...candidate, ...patch(candidate) }
              : candidate
          )
        );

      /**
       * Fit the model's answer and land it. The answer is recorded first, so
       * a failed fit is repeated without another paid run.
       */
      const fitAndLand = async (
        run: ClipEditRun,
        rawAssetId: string,
        answer?: Uint8Array
      ): Promise<Record<string, unknown>> => {
        const recorded = { ...run, raw_asset_id: rawAssetId };
        const noted = await writeRun(run.request_id, () => ({
          run: recorded
        }));
        if (isError(noted)) return noted;
        const { fitClipEditResult } = await import(
          "@nodetool-ai/runtime/compose-clip-edits"
        );
        const fitted = await fitClipEditResult({
          result: answer ?? (await videoBytes(context, rawAssetId)),
          sliceSeconds: run.slice_seconds,
          offsetSeconds: run.offset_seconds,
          durationSeconds: run.range_seconds,
          signal: context.signal
        });
        const resultId = await saveVideo(context, "Clip edit", fitted);
        // A stopped, discarded or re-ranged edit takes no result.
        const landed = await writeRun(run.request_id, () =>
          landedClipEditRun(recorded, resultId)
        );
        if (isError(landed)) return landed;
        const current = await freshOwner();
        const warning = overlapWarning(current.clip_edits ?? [], editId);
        return {
          ok: true,
          shot_id: owner.id,
          edit_id: editId,
          status: "ready",
          result_asset_id: resultId,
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
        let pending = edit.run;
        if (pending && !pending.raw_asset_id) {
          // The process that ran it may be gone while the render finished.
          const { Prediction } = await import("@nodetool-ai/models");
          const rows = await Prediction.byRequestIds(context.userId ?? "", [
            pending.request_id
          ]);
          const paid = rows.find((row) => row.status === "completed")
            ?.asset_ids?.[0];
          if (paid) {
            pending = { ...pending, raw_asset_id: paid };
          } else {
            const { cancelGenerationForUser } = await import(
              "../generation-cancel.js"
            );
            for (const row of rows) {
              await cancelGenerationForUser(
                row.id,
                context.userId ?? "",
                run.store
              );
            }
          }
        }
        const saved = await writeEdits((current) =>
          patchClipEdit(
            current,
            editId,
            endedClipEditRun({ ...edit, run: pending }, CLIP_EDIT_STOPPED)
          )
        );
        if (isError(saved)) return saved;
        const stopped = saved.clip_edits?.find((e) => e.id === editId);
        return { ok: true, shot_id: owner.id, ...(stopped && editView(stopped, 0)) };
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
        const marked = await writeEdits((current) =>
          patchClipEdit(current, editId, {
            status: "rendering",
            failure_reason: undefined
          })
        );
        if (isError(marked)) return marked;
        try {
          return await fitAndLand(unfitted, unfitted.raw_asset_id);
        } catch (error) {
          return fail(
            unfitted.request_id,
            error instanceof Error ? error.message : String(error)
          );
        }
      }
      const prompt = clipEditPrompt(edit);
      if (!prompt) return { error: "The edit does not say what to change." };
      const model = await videoEditModel(
        context,
        text(params["provider"]) ||
          (edit.model?.provider ?? text(doc.videoModel?.["provider"])),
        text(params["model"]) || (edit.model?.id ?? text(doc.videoModel?.["id"]))
      );
      if (isError(model)) return model;
      const sendFrame =
        model.tasks.includes("video_to_video_reference") &&
        (edit.send_frame ?? true);

      const slice = clipEditSlice(
        edit,
        clipSeconds,
        minClipSeconds(model.durations)
      );
      const { randomUUID } = await import("node:crypto");
      const requestId = randomUUID();
      const editRun: ClipEditRun = {
        request_id: requestId,
        started_at: new Date().toISOString(),
        source_edit_ids: overlappingKeptEditIds(edits, base, edit, editId),
        slice_seconds: slice.endSeconds - slice.startSeconds,
        offset_seconds: slice.offsetSeconds,
        range_seconds: edit.end_seconds - edit.start_seconds
      };
      // The earlier result stays until this run lands.
      const marked = await writeEdits((current) =>
        patchClipEdit(current, editId, {
          status: "rendering",
          model: {
            id: model.model,
            provider: model.provider
          } as ClipEdit["model"],
          send_frame: sendFrame,
          run: editRun,
          failure_reason: undefined
        })
      );
      if (isError(marked)) return marked;

      try {
        // Over a kept edit the model must see what the clip shows now.
        let sourceAssetId = base;
        if (overlapsKeptEdit(edits, base, edit, editId)) {
          sourceAssetId =
            clipHoldsKeptEdits(clip, edits) && clip.asset_id
              ? clip.asset_id
              : await composeKept(context, edits, base, clipSeconds);
        }
        const sent = { ...editRun, source_asset_id: sourceAssetId };
        const noted = await writeRun(requestId, () => ({ run: sent }));
        if (isError(noted)) return noted;
        const { trimVideoWindow } = await import(
          "@nodetool-ai/runtime/trim-video-window"
        );
        const source = await trimVideoWindow(
          await videoBytes(context, sourceAssetId),
          Math.round(slice.startSeconds * 1000),
          Math.round(slice.endSeconds * 1000),
          context.signal
        );
        const referenceId = sendFrame ? edit.frame_asset_id : null;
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
        const rendered = await host.renderMedia(
          context,
          {
            provider: model.provider,
            capability: "video_to_video",
            model: model.model,
            params: {
              video: source,
              prompt,
              durationSeconds: editRun.slice_seconds,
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
          rendered.output instanceof Uint8Array ? rendered.output : undefined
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
