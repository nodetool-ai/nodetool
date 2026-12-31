/**
 * The paid requests of storyboard range edits: the image fix of one frame and
 * the video edit of a range.
 *
 * They are tracked apart from {@link useStoryboardGenerationStore} because a
 * range edit is not a shot render: it must not add a take, change the selected
 * clip or mark the shot as generating, and one shot can have several at once.
 * Recovery is the same: the request ids are persisted, and the generation row
 * settles a request whose reply was lost in a reload.
 */

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  awaitsClipEditRun,
  CLIP_EDIT_STOPPED,
  clipEditIsCurrent,
  endedClipEditRun,
  landedClipEditRun,
  patchClipEdit,
  type ClipEdit,
  type ClipEditRun,
  type ShotModelRef
} from "@nodetool-ai/protocol";

import {
  globalWebSocketManager,
  type WebSocketMessage
} from "../../lib/websocket/GlobalWebSocketManager";
import {
  isSettled,
  lookupGenerations
} from "../../lib/websocket/lookupGenerations";
import { watchGeneration } from "../../lib/websocket/generationWatch";
import { trpcClient } from "../../trpc/client";
import { getErrorMessage } from "../../utils/errorHandling";
import isEqual from "../../utils/isEqual";
import { isString } from "../../utils/typePredicates";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useStoryboardStore } from "./StoryboardStore";

export interface ClipEditJob {
  requestId: string;
  boardId: string;
  shotId: string;
  editId: string;
  /** `frame` fixes the paused frame, `video` edits the range. */
  step: "frame" | "video";
  /** Run metadata persisted so reloads before autosave can still fit and land. */
  run?: ClipEditRun;
  model?: ShotModelRef;
  sendFrame?: boolean;
  baseAssetId?: string;
  range?: { startSeconds: number; endSeconds: number };
  priorResultAssetId?: string | null;
  priorFailureReason?: string;
  /** Snapshot of the edit at dispatch, used only when the board was unsaved. */
  editSnapshot?: ClipEdit;
  /** True when a storyboard saver confirmed persisting the board before dispatch. */
  boardSaved?: boolean;
}

interface ClipEditJobState {
  /** requestId → a request still waiting for its result. */
  jobs: Record<string, ClipEditJob>;
  /** editId → a fixed frame waiting for the creator's decision. */
  proposals: Record<string, string>;
  /** editId → why the last frame fix failed. */
  frameErrors: Record<string, string>;
}

export const useClipEditJobStore = create<ClipEditJobState>()(
  persist(
    (): ClipEditJobState => ({ jobs: {}, proposals: {}, frameErrors: {} }),
    {
      name: "nodetool-storyboard-clip-edits",
      version: 1,
      storage: createJSONStorage(() => localStorage)
    }
  )
);

const without = <T>(
  record: Record<string, T>,
  key: string
): Record<string, T> => {
  const next = { ...record };
  delete next[key];
  return next;
};

export const clearClipEditFrame = (editId: string): void => {
  useClipEditJobStore.setState((state) => ({
    proposals: without(state.proposals, editId),
    frameErrors: without(state.frameErrors, editId)
  }));
};

const subscriptions = new Map<string, () => void>();
/** Requests whose result is being written, so a second reply is ignored. */
const settling = new Set<string>();
/** Monotonic generation per edit bumped on frame cancel/skip/re-propose. */
const frameCancelEpochs = new Map<string, number>();

export const currentFrameCancelEpoch = (editId: string): number =>
  frameCancelEpochs.get(editId) ?? 0;

export const bumpFrameCancelEpoch = (editId: string): number => {
  const next = (frameCancelEpochs.get(editId) ?? 0) + 1;
  frameCancelEpochs.set(editId, next);
  return next;
};

/** Whether two snapshots of an edit carry the same frame-proposal inputs. */
export const sameFrameProposalInputs = (a: ClipEdit, b: ClipEdit): boolean =>
  a.base_asset_id === b.base_asset_id &&
  a.start_seconds === b.start_seconds &&
  a.end_seconds === b.end_seconds &&
  a.frame_seconds === b.frame_seconds &&
  a.comment === b.comment &&
  a.instruction === b.instruction &&
  isEqual(a.marks, b.marks);

const stopListening = (requestId: string): void => {
  subscriptions.get(requestId)?.();
  subscriptions.delete(requestId);
};

const dropJob = (requestId: string): void => {
  stopListening(requestId);
  useClipEditJobStore.setState((state) => ({
    jobs: without(state.jobs, requestId)
  }));
};

/** A run with no record after this long was lost. */
const LOST_AFTER_MS = 120_000;

/**
 * Stop waiting for an edit's requests and ask the server to abort them.
 * `runId` names a run started elsewhere, which has no local job.
 */
export const cancelClipEditJobs = (
  editId: string,
  step?: ClipEditJob["step"],
  runId?: string
): void => {
  if (!step || step === "frame") {
    bumpFrameCancelEpoch(editId);
  }
  const ids = Object.values(useClipEditJobStore.getState().jobs)
    .filter((job) => job.editId === editId && (!step || job.step === step))
    .map((job) => job.requestId);
  ids.forEach(dropJob);
  if (runId && !ids.includes(runId)) {
    ids.push(runId);
  }
  if (ids.length === 0) {
    return;
  }
  globalWebSocketManager
    .send({
      command: "cancel_generation",
      request_id: crypto.randomUUID(),
      data: { request_ids: ids }
    })
    .catch((error: unknown) => {
      console.error("Failed to cancel a range edit on the server:", error);
    });
};

interface Outcome {
  assetIds: readonly string[];
  errorMessage: string;
}

interface EditAddress {
  boardId: string;
  shotId: string;
  editId: string;
}

const findEdit = ({
  boardId,
  shotId,
  editId
}: EditAddress): ClipEdit | undefined =>
  useStoryboardStore
    .getState()
    .getBoard(boardId)
    ?.shots.find((shot) => shot.id === shotId)
    ?.clip_edits?.find((edit) => edit.id === editId);

const patchEdit = (
  { boardId, shotId, editId }: EditAddress,
  patch: Partial<ClipEdit>
): void =>
  useStoryboardStore
    .getState()
    .setShotClipEdits(boardId, shotId, (edits) =>
      patchClipEdit(edits, editId, patch)
    );

const report = (editId: string, reason: string): void => {
  useNotificationStore.getState().addNotification({
    type: "error",
    alert: true,
    content: reason,
    dedupeKey: `storyboard-clip-edit:${editId}`,
    replaceExisting: true
  });
};

/** End the run `requestId` started, if it is still the one awaited. */
const failRun = (
  address: EditAddress,
  requestId: string,
  reason: string
): void => {
  const edit = findEdit(address);
  if (edit && awaitsClipEditRun(edit, requestId)) {
    patchEdit(address, endedClipEditRun(edit, reason));
    report(address.editId, reason);
  }
};

const failJob = (job: ClipEditJob, reason: string): void => {
  if (job.step === "video") {
    failRun(job, job.requestId, reason);
    return;
  }
  useClipEditJobStore.setState((state) => ({
    frameErrors: { ...state.frameErrors, [job.editId]: reason }
  }));
  report(job.editId, reason);
};

type JobEditResolution = "ready" | "discarded" | "unresolved";

/**
 * Reconcile a persisted job against the loaded board before fitting or
 * settling. Recovers unsaved runs from the job's recovery metadata when a
 * reload beat autosave, and distinguishes proven discards/stops/supersessions
 * from states where dropping the job would orphan a paid result.
 */
const reconcileJobEdit = (job: ClipEditJob): JobEditResolution => {
  const board = useStoryboardStore.getState().getBoard(job.boardId);
  if (!board) {
    return "unresolved";
  }
  const shot = board.shots.find((candidate) => candidate.id === job.shotId);
  if (!shot) {
    return "discarded";
  }
  const edit = shot.clip_edits?.find((candidate) => candidate.id === job.editId);
  if (!edit) {
    if (job.boardSaved) {
      return "discarded";
    }
    if (job.editSnapshot) {
      const restored: ClipEdit =
        job.step === "video" && job.run
          ? {
              ...job.editSnapshot,
              status: "rendering",
              run: job.run,
              failure_reason: undefined
            }
          : job.editSnapshot;
      useStoryboardStore
        .getState()
        .setShotClipEdits(job.boardId, job.shotId, (edits) =>
          edits.some((candidate) => candidate.id === job.editId)
            ? [...edits]
            : [...edits, restored]
        );
      return "ready";
    }
    return job.step === "frame" ? "discarded" : "unresolved";
  }
  if (job.step === "frame") {
    if (
      edit.status === "kept" ||
      !clipEditIsCurrent(shot, edit) ||
      (job.editSnapshot && !sameFrameProposalInputs(edit, job.editSnapshot))
    ) {
      return "discarded";
    }
    return "ready";
  }
  if (awaitsClipEditRun(edit, job.requestId)) {
    return "ready";
  }
  if (
    edit.status === "kept" ||
    (edit.run && edit.run.request_id !== job.requestId) ||
    (job.baseAssetId && edit.base_asset_id !== job.baseAssetId) ||
    (job.range &&
      (edit.start_seconds !== job.range.startSeconds ||
        edit.end_seconds !== job.range.endSeconds)) ||
    (job.priorResultAssetId !== undefined &&
      (edit.result_asset_id ?? null) !== job.priorResultAssetId) ||
    (edit.failure_reason === CLIP_EDIT_STOPPED &&
      (job.boardSaved || job.priorFailureReason !== CLIP_EDIT_STOPPED))
  ) {
    return "discarded";
  }
  if (job.run) {
    const patch: Partial<ClipEdit> = {
      status: "rendering",
      run: job.run,
      failure_reason: undefined
    };
    if (job.model) {
      patch.model = job.model;
    }
    if (job.sendFrame !== undefined) {
      patch.send_frame = job.sendFrame;
    }
    patchEdit(job, patch);
    return "ready";
  }
  return "unresolved";
};

/**
 * Fit the model's answer to the range and make it the edit's result. The
 * answer is recorded on the edit first, so a failed fit can be repeated
 * without paying for another run. Returns true once the result (or raw paid
 * asset) is recorded or the run is proven intentionally discarded/superseded.
 */
export const fitClipEditRun = async (
  address: EditAddress,
  requestId: string,
  rawAssetId: string
): Promise<boolean> => {
  const edit = findEdit(address);
  if (!edit?.run || !awaitsClipEditRun(edit, requestId)) {
    if (!edit) {
      return false;
    }
    return Boolean(
      edit.status === "kept" ||
        (edit.run && edit.run.request_id !== requestId) ||
        edit.failure_reason === CLIP_EDIT_STOPPED
    );
  }
  const run = { ...edit.run, raw_asset_id: rawAssetId };
  patchEdit(address, { run });
  try {
    const fitted = await trpcClient.storyboards.fitClipEdit.mutate({
      storyboardId: address.boardId,
      assetId: rawAssetId,
      sliceSeconds: run.slice_seconds,
      offsetSeconds: run.offset_seconds,
      durationSeconds: run.range_seconds
    });
    // Discarded, stopped or retried while the result was being fitted. Only
    // the edit is touched: the result is no take of the shot.
    if (awaitsClipEditRun(findEdit(address), requestId)) {
      patchEdit(address, landedClipEditRun(run, fitted.assetId));
    }
    return true;
  } catch (error) {
    failRun(
      address,
      requestId,
      getErrorMessage(error, "The result could not be prepared.")
    );
    return true;
  }
};

export const settleClipEditJob = async (
  requestId: string,
  outcome: Outcome
): Promise<void> => {
  const job = useClipEditJobStore.getState().jobs[requestId];
  if (!job || settling.has(requestId)) {
    return;
  }
  // A board that is not loaded has nowhere to write; the job stays for the
  // next time it is opened.
  if (!useStoryboardStore.getState().getBoard(job.boardId)) {
    return;
  }
  settling.add(requestId);
  let shouldDrop = false;
  try {
    const resolution = reconcileJobEdit(job);
    if (resolution === "unresolved") {
      return;
    }
    if (resolution === "discarded") {
      shouldDrop = true;
      return;
    }
    const assetId = outcome.assetIds[0];
    if (!assetId || outcome.errorMessage) {
      failJob(job, outcome.errorMessage || "The model returned no file.");
      shouldDrop = true;
    } else if (job.step === "frame") {
      useClipEditJobStore.setState((state) => ({
        proposals: { ...state.proposals, [job.editId]: assetId }
      }));
      shouldDrop = true;
    } else {
      shouldDrop = await fitClipEditRun(job, requestId, assetId);
    }
  } finally {
    settling.delete(requestId);
    if (shouldDrop) {
      dropJob(requestId);
    }
  }
};

const assetIdsOf = (result: unknown): string[] => {
  const ids = (result as { asset_ids?: unknown } | undefined)?.asset_ids;
  return Array.isArray(ids) ? ids.filter(isString) : [];
};

const listen = (requestId: string): void => {
  if (subscriptions.has(requestId)) {
    return;
  }
  const unsubscribe = globalWebSocketManager.subscribe(
    requestId,
    (message: WebSocketMessage) => {
      if (message.type !== "rpc_response") {
        return;
      }
      const response = message as WebSocketMessage & {
        result?: unknown;
        error?: { message?: string };
      };
      void settleClipEditJob(requestId, {
        assetIds: assetIdsOf(response.result),
        errorMessage: response.error?.message ?? ""
      });
    }
  );
  const stopWatch = watchGeneration(requestId, null, (outcome) => {
    if (outcome) {
      void settleClipEditJob(requestId, {
        assetIds: outcome.assetIds,
        errorMessage:
          outcome.status === "completed" ? "" : (outcome.error ?? "")
      });
    }
  });
  subscriptions.set(requestId, () => {
    stopWatch();
    unsubscribe();
  });
};

/** Record a request, then send it. A send that fails settles it as failed. */
export const startClipEditJob = async (
  job: ClipEditJob,
  data: Record<string, unknown>
): Promise<void> => {
  cancelClipEditJobs(job.editId, job.step);
  useClipEditJobStore.setState((state) => ({
    jobs: { ...state.jobs, [job.requestId]: job },
    frameErrors: without(state.frameErrors, job.editId),
    proposals:
      job.step === "frame"
        ? without(state.proposals, job.editId)
        : state.proposals
  }));
  listen(job.requestId);
  try {
    await globalWebSocketManager.send({
      command: "generate_media",
      request_id: job.requestId,
      data
    });
  } catch (error) {
    await settleClipEditJob(job.requestId, {
      assetIds: [],
      errorMessage: getErrorMessage(error, "Could not send the request.")
    });
  }
};

/**
 * The jobs of runs the stored board still waits for and this browser does not
 * know: started elsewhere, or with storage cleared. A recorded answer is
 * fitted here.
 */
const adoptClipEditRuns = (boardId: string): void => {
  const board = useStoryboardStore.getState().getBoard(boardId);
  const { jobs } = useClipEditJobStore.getState();
  const known = new Set(
    Object.values(jobs)
      .filter((job) => job.step === "video")
      .map((job) => job.editId)
  );
  for (const shot of board?.shots ?? []) {
    for (const edit of shot.clip_edits ?? []) {
      if (edit.status !== "rendering" || known.has(edit.id)) {
        continue;
      }
      const address = { boardId, shotId: shot.id, editId: edit.id };
      if (!edit.run) {
        patchEdit(address, endedClipEditRun(edit, CLIP_EDIT_STOPPED));
      } else if (edit.run.raw_asset_id) {
        void fitClipEditRun(
          address,
          edit.run.request_id,
          edit.run.raw_asset_id
        );
      } else {
        const requestId = edit.run.request_id;
        useClipEditJobStore.setState((state) => ({
          jobs: {
            ...state.jobs,
            [requestId]: { ...address, requestId, step: "video" }
          }
        }));
      }
    }
  }
};

/**
 * Pick up a board's requests that were in flight before a reload. A video run
 * with no record on the server is shown as stopped once it is old enough.
 */
export const reattachClipEditJobs = async (boardId: string): Promise<void> => {
  adoptClipEditRuns(boardId);
  const initialJobs = Object.values(useClipEditJobStore.getState().jobs).filter(
    (job) => job.boardId === boardId
  );
  const jobs: ClipEditJob[] = [];
  for (const job of initialJobs) {
    const resolution = reconcileJobEdit(job);
    if (resolution === "discarded") {
      dropJob(job.requestId);
    } else {
      jobs.push(job);
    }
  }
  if (jobs.length === 0) {
    return;
  }
  let answered = true;
  const outcomes = await lookupGenerations(
    jobs.map((job) => job.requestId),
    () => {
      answered = false;
    }
  );
  await Promise.all(
    jobs.map(async (job) => {
      const outcome = outcomes.get(job.requestId);
      if (outcome && isSettled(outcome.status)) {
        await settleClipEditJob(job.requestId, {
          assetIds: outcome.assetIds,
          errorMessage:
            outcome.status === "completed" ? "" : (outcome.error ?? "")
        });
        return;
      }
      if (!outcome && answered && job.step === "video") {
        const startedAt =
          findEdit(job)?.run?.started_at ?? job.run?.started_at;
        const age = startedAt ? Date.now() - Date.parse(startedAt) : Infinity;
        if (!(age < LOST_AFTER_MS)) {
          failRun(job, job.requestId, CLIP_EDIT_STOPPED);
          dropJob(job.requestId);
          return;
        }
        // The row may not be open yet: look again when it must be.
        setTimeout(
          () => void reattachClipEditJobs(boardId),
          LOST_AFTER_MS - age + 1000
        );
      }
      listen(job.requestId);
    })
  );
};

export const __resetClipEditJobsForTests = (): void => {
  for (const stop of subscriptions.values()) {
    stop();
  }
  subscriptions.clear();
  settling.clear();
  frameCancelEpochs.clear();
  useClipEditJobStore.setState({ jobs: {}, proposals: {}, frameErrors: {} });
};
