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
import { patchClipEdit } from "@nodetool-ai/protocol";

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
import { isString } from "../../utils/typePredicates";
import { useNotificationStore } from "../NotificationStore";
import { useStoryboardStore } from "./StoryboardStore";

export interface ClipEditJob {
  requestId: string;
  boardId: string;
  shotId: string;
  editId: string;
  /** `frame` fixes the paused frame, `video` edits the range. */
  step: "frame" | "video";
  /** The slice sent to the video model, and where the range sits in it. */
  sliceSeconds: number;
  offsetSeconds: number;
  rangeSeconds: number;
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

/** Stop waiting for an edit's requests and ask the server to abort them. */
export const cancelClipEditJobs = (
  editId: string,
  step?: ClipEditJob["step"]
): void => {
  const ids = Object.values(useClipEditJobStore.getState().jobs)
    .filter((job) => job.editId === editId && (!step || job.step === step))
    .map((job) => job.requestId);
  if (ids.length === 0) {
    return;
  }
  ids.forEach(dropJob);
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

const failJob = (job: ClipEditJob, reason: string): void => {
  if (job.step === "frame") {
    useClipEditJobStore.setState((state) => ({
      frameErrors: { ...state.frameErrors, [job.editId]: reason }
    }));
  } else {
    useStoryboardStore
      .getState()
      .setShotClipEdits(job.boardId, job.shotId, (edits) =>
        patchClipEdit(edits, job.editId, {
          status: "failed",
          failure_reason: reason
        })
      );
  }
  useNotificationStore.getState().addNotification({
    type: "error",
    alert: true,
    content: reason,
    dedupeKey: `storyboard-clip-edit:${job.editId}`,
    replaceExisting: true
  });
};

const editStillExists = (job: ClipEditJob): boolean =>
  useStoryboardStore
    .getState()
    .getBoard(job.boardId)
    ?.shots.find((shot) => shot.id === job.shotId)
    ?.clip_edits?.some((edit) => edit.id === job.editId) === true;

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
  try {
    if (!editStillExists(job)) {
      return;
    }
    const assetId = outcome.assetIds[0];
    if (!assetId || outcome.errorMessage) {
      failJob(job, outcome.errorMessage || "The model returned no file.");
      return;
    }
    if (job.step === "frame") {
      useClipEditJobStore.setState((state) => ({
        proposals: { ...state.proposals, [job.editId]: assetId }
      }));
      return;
    }
    const fitted = await trpcClient.storyboards.fitClipEdit.mutate({
      storyboardId: job.boardId,
      assetId,
      sliceSeconds: job.sliceSeconds,
      offsetSeconds: job.offsetSeconds,
      durationSeconds: job.rangeSeconds
    });
    // Discarded or retried while the result was being fitted.
    if (!useClipEditJobStore.getState().jobs[requestId]) {
      return;
    }
    // Only the edit is touched: the result is no take of the shot, and a
    // clip rendered meanwhile stays as it is.
    useStoryboardStore
      .getState()
      .setShotClipEdits(job.boardId, job.shotId, (edits) =>
        patchClipEdit(edits, job.editId, {
          status: "ready",
          result_asset_id: fitted.assetId,
          failure_reason: undefined
        })
      );
  } catch (error) {
    if (useClipEditJobStore.getState().jobs[requestId]) {
      failJob(job, getErrorMessage(error, "The result could not be prepared."));
    }
  } finally {
    settling.delete(requestId);
    dropJob(requestId);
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

/** Pick up a board's requests that were in flight before a reload. */
export const reattachClipEditJobs = async (boardId: string): Promise<void> => {
  const jobs = Object.values(useClipEditJobStore.getState().jobs).filter(
    (job) => job.boardId === boardId
  );
  if (jobs.length === 0) {
    return;
  }
  const outcomes = await lookupGenerations(jobs.map((job) => job.requestId));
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
  useClipEditJobStore.setState({ jobs: {}, proposals: {}, frameErrors: {} });
};
