import { useCallback, useEffect } from "react";
import { trpcClient } from "../../trpc/client";
import { queryClient } from "../../queryClient";
import { fetchWorkflowById, workflowQueryKey } from "../../serverState/useWorkflow";
import {
  useTimelineStore,
  useTimelineStoreApi
} from "./TimelineStore";
import {
  attachJobTimeline,
  clipJobKey,
  getJobTimeline,
  useTimelineGenerationStore
} from "./TimelineGenerationStore";
import { findClipById } from "@nodetool-ai/timeline-editor/stores/clipLookup";
import { getWorkflowRunnerStore } from "../../stores/WorkflowRunner";
import { graphNodeToReactFlowNode } from "../../stores/graphNodeToReactFlowNode";
import { graphEdgeToReactFlowEdge } from "../../stores/graphEdgeToReactFlowEdge";
import type { Node as WorkflowGraphNode } from "../../stores/ApiTypes";
import useStatusStore from "../../stores/StatusStore";
import useResultsStore from "../../stores/ResultsStore";
import useErrorStore from "../../stores/ErrorStore";
import { normalizeOutputUpdateValue, isOutputUpdate } from "../../stores/outputUpdateValue";
import { extractAssetId } from "../../stores/outputAssetId";
import {
  globalWebSocketManager,
  WebSocketMessage
} from "../../lib/websocket/GlobalWebSocketManager";
import { useTimelineDirectGenJob } from "./useTimelineDirectGenJob";
import { isNumber, isObjectLike, isString } from "../../utils/typePredicates";

interface JobSubscriptionContext {
  clipId: string;
  /** The sequence the clip belongs to, when the job recorded one. */
  sequenceId?: string | null;
  workflowId: string;
  selectedOutputNodeId?: string;
}

type NonGeneratingClipStatus = "locked" | "draft" | "stale" | "generated";

/**
 * Minimal clip shape needed to derive a non-generating status.
 * This keeps the hook decoupled from timeline package type imports.
 */
interface TimelineClipLike {
  locked: boolean;
  sourceType: "imported" | "generated";
  currentAssetId?: string;
  dependencyHash?: string;
  lastGeneratedHash?: string;
}

const jobSubscriptions = new Map<string, () => void>();
const jobContexts = new Map<string, JobSubscriptionContext>();
/** jobId → node id → the last value that node output in that job. */
const jobOutputs = new Map<string, Map<string, unknown>>();
// Clips whose generateClip() is past the single-flight guard but hasn't
// registered its job yet (the start path awaits a workflow fetch and the
// runner before registerJob). A synchronous marker closes the double-click
// hole where two calls both pass the store-based guard.
const startingClips = new Set<string>();

const isActiveStatus = (status: string): boolean =>
  status === "queued" || status === "running";

const isDirectGenKind = (kind: string | undefined): boolean =>
  kind === "text-to-image" ||
  kind === "image-to-image" ||
  kind === "text-to-video" ||
  kind === "image-to-video" ||
  kind === "text-to-audio" ||
  kind === "text-to-music";

/**
 * Compute the non-generating clip status from current clip fields. Used by
 * generation hooks to settle back to a sensible idle state after a job
 * ends (e.g. cancel, completion, failure).
 */
export const deriveIdleClipStatus = (
  clip: TimelineClipLike
): NonGeneratingClipStatus => {
  if (clip.locked) {
    return "locked";
  }
  if (clip.sourceType === "generated" && !clip.currentAssetId) {
    return "draft";
  }
  if (
    clip.dependencyHash !== undefined &&
    clip.lastGeneratedHash !== undefined &&
    clip.dependencyHash !== clip.lastGeneratedHash
  ) {
    return "stale";
  }
  return "generated";
};

const unsubscribeJob = (jobId: string): void => {
  const unsubscribe = jobSubscriptions.get(jobId);
  if (unsubscribe) {
    unsubscribe();
    jobSubscriptions.delete(jobId);
  }
  jobContexts.delete(jobId);
  jobOutputs.delete(jobId);
};

export const __resetGenerateClipSubscriptionsForTests = (): void => {
  for (const unsubscribe of jobSubscriptions.values()) {
    unsubscribe();
  }
  jobSubscriptions.clear();
  jobContexts.clear();
  jobOutputs.clear();
  startingClips.clear();
};

export const __setJobContextForTests = (
  jobId: string,
  context: JobSubscriptionContext
): void => {
  jobContexts.set(jobId, context);
};

const forwardWorkflowMessage = (
  workflowId: string,
  message: WebSocketMessage
): void => {
  // Per-node status/error are scoped by the producing run's job_id so
  // concurrent same-workflow runs stay isolated. Skip the write if absent.
  const jobId =
    isString(message.job_id) ? message.job_id : undefined;

  if (message.type === "prediction" && isString(message.node_id)) {
    if (message.status === "booting" && jobId) {
      useStatusStore
        .getState()
        .setStatus(workflowId, jobId, message.node_id, "booting");
    }
    return;
  }

  if (
    message.type === "node_progress" &&
    isString(message.node_id) &&
    isNumber(message.progress) &&
    isNumber(message.total)
  ) {
    if (jobId) {
      useResultsStore.getState().setProgress(
        workflowId,
        jobId,
        message.node_id,
        message.progress,
        message.total,
        isString(message.chunk) ? message.chunk : undefined
      );
    }
    const progressPercent =
      message.total > 0 ? (message.progress / message.total) * 100 : 0;
    if (isString(message.job_id)) {
      useTimelineGenerationStore
        .getState()
        .updateJobProgress(message.job_id, progressPercent);
    }
    return;
  }

  if (message.type === "node_update" && isString(message.node_id)) {
    if (!jobId) {
      return;
    }
    const nodeStatus =
      isString(message.status)
        ? message.status
        : isObjectLike(message.status)
          ? message.status
        : undefined;
    useStatusStore
      .getState()
      .setStatus(workflowId, jobId, message.node_id, nodeStatus);
    const nodeError =
      isString(message.error) && message.error.trim().length > 0
        ? message.error
        : null;
    useErrorStore
      .getState()
      .setError(workflowId, jobId, message.node_id, nodeError);
    return;
  }

  if (isOutputUpdate(message) && isString(message.node_id) && jobId) {
    useResultsStore
      .getState()
      .setOutputResult(
        workflowId,
        jobId,
        message.node_id,
        normalizeOutputUpdateValue(message),
        true
      );
  }
};

export const handleJobMessage = async (jobId: string, message: WebSocketMessage): Promise<void> => {
  const context = jobContexts.get(jobId);
  if (!context) {
    return;
  }

  const generationStore = useTimelineGenerationStore.getState();
  if (!generationStore.jobToClip[jobId]) {
    // A replacement may have registered between an output and completion.
    unsubscribeJob(jobId);
    return;
  }

  forwardWorkflowMessage(context.workflowId, message);

  // Every node's output is kept: the output node is resolved at completion,
  // and a job restored after a reload may have subscribed before its clip
  // was loaded.
  if (isOutputUpdate(message) && isString(message.node_id)) {
    const outputs = jobOutputs.get(jobId) ?? new Map<string, unknown>();
    outputs.set(message.node_id, normalizeOutputUpdateValue(message));
    jobOutputs.set(jobId, outputs);
  }

  if (message.type !== "job_update") {
    return;
  }

  const status = message.status;
  if (status === "queued") {
    generationStore.updateJobStatus(jobId, "queued");
    return;
  }

  if (status === "running") {
    generationStore.updateJobStatus(jobId, "running");
    return;
  }

  if (status === "completed") {
    const outputNodeId =
      context.selectedOutputNodeId ??
      findClipById(getJobTimeline(jobId)?.getState().clips ?? [], context.clipId)
        ?.selectedOutputNodeId;
    const assetId = outputNodeId
      ? extractAssetId(jobOutputs.get(jobId)?.get(outputNodeId))
      : undefined;

    // A run can report "completed" without producing the selected output
    // asset (e.g. a node errored mid-flight). Surface that as a failure
    // instead of silently reverting the clip to draft.
    if (!assetId) {
      const errorMessage =
        "Workflow finished without producing an output asset.";
      useErrorStore
        .getState()
        .setError(
          context.workflowId,
          jobId,
          outputNodeId ?? "__job__",
          errorMessage
        );
      generationStore.updateJobStatus(jobId, "failed", { errorMessage });
      unsubscribeJob(jobId);
      return;
    }

    // The store's completed handler applies the asset to the clip: it
    // appends a ClipVersion, sets currentAssetId / lastGeneratedHash
    // (unless locked) and settles clip.status.
    generationStore.updateJobStatus(jobId, "completed", { assetId });
    generationStore.clearJob(context.clipId, context.sequenceId, jobId);
    unsubscribeJob(jobId);
    return;
  }

  if (status === "failed" || status === "timed_out") {
    const errorMessage =
      isString(message.error) && message.error.trim().length > 0
        ? message.error
        : `Job ${status}`;

    const nodeId = context.selectedOutputNodeId ?? "__job__";
    useErrorStore
      .getState()
      .setError(context.workflowId, jobId, nodeId, errorMessage);
    generationStore.updateJobStatus(jobId, "failed", { errorMessage });
    unsubscribeJob(jobId);
    return;
  }

  if (status === "cancelled") {
    // Resolve the job's own timeline before the job record is cleared.
    const jobTimeline = getJobTimeline(jobId);
    generationStore.clearJob(context.clipId, context.sequenceId, jobId);
    const clip = findClipById(jobTimeline?.getState().clips ?? [], context.clipId);
    if (clip && jobTimeline) {
      jobTimeline
        .getState()
        .patchClip(context.clipId, { status: deriveIdleClipStatus(clip) });
    }
    unsubscribeJob(jobId);
  }
};

const subscribeJob = async (
  jobId: string,
  context: JobSubscriptionContext,
  reconnect: boolean
): Promise<void> => {
  if (jobSubscriptions.has(jobId)) {
    jobContexts.set(jobId, context);
    return;
  }

  // Reserve the slot synchronously, before the `ensureConnection` await
  // below, so a concurrent call for the same jobId (generateClip's
  // post-registerJob subscribe racing the `registerJob` store write that
  // triggers useTimelineGenerationSubscriptions) sees `has()` return true
  // and bails instead of both subscribing and leaking a listener.
  const reservation = () => {};
  jobSubscriptions.set(jobId, reservation);
  jobContexts.set(jobId, context);

  try {
    await globalWebSocketManager.ensureConnection();
    if (jobSubscriptions.get(jobId) !== reservation) {
      return;
    }
    const unsubscribe = globalWebSocketManager.subscribe(jobId, (message) =>
      void handleJobMessage(jobId, message)
    );
    jobSubscriptions.set(jobId, unsubscribe);
  } catch (error) {
    // Undo the reservation so a later retry can subscribe.
    jobSubscriptions.delete(jobId);
    throw error;
  }

  if (reconnect) {
    await globalWebSocketManager.send({
      type: "reconnect_job",
      command: "reconnect_job",
      data: {
        job_id: jobId,
        workflow_id: context.workflowId
      }
    });
  }
};

export const useTimelineGenerationSubscriptions = (): void => {
  const timeline = useTimelineStoreApi();
  // A job restored after a reload waits for its own sequence to be the one
  // loaded here. Subscribing earlier read the clip from a document that was
  // still loading, so the result was marked failed or written elsewhere.
  const sequenceId = useTimelineStore((state) => state.sequenceId);
  // A sorted, comma-joined string of active job ids — a primitive, so it only
  // changes identity when a job *enters or leaves* the active set, never on
  // the progress-only updates `updateJobProgress` publishes per WebSocket
  // message. That keeps this subscribe/unsubscribe effect from re-running
  // (and re-rendering the shell that hosts this hook) per progress tick.
  const activeJobIdsKey = useTimelineGenerationStore((state) =>
    Object.values(state.clipJobs)
      .filter((job) => isActiveStatus(job.status))
      .map((job) => job.jobId)
      .sort()
      .join(",")
  );

  useEffect(() => {
    const clipJobs = useTimelineGenerationStore.getState().clipJobs;
    const activeJobs = Object.values(clipJobs).filter((job) =>
      isActiveStatus(job.status)
    );

    const activeJobIdSet = new Set(activeJobs.map((job) => job.jobId));

    for (const [jobId] of jobSubscriptions) {
      if (!activeJobIdSet.has(jobId)) {
        unsubscribeJob(jobId);
      }
    }

    for (const job of activeJobs) {
      if (job.sequenceId && job.sequenceId !== sequenceId) {
        continue;
      }
      if (job.sequenceId && !jobSubscriptions.has(job.jobId)) {
        // A restored job has no store handle. This editor shows its sequence.
        attachJobTimeline(job.jobId, timeline);
      }
      if (getJobTimeline(job.jobId) !== timeline) {
        continue;
      }
      void subscribeJob(
        job.jobId,
        {
          clipId: job.clipId,
          sequenceId: job.sequenceId,
          workflowId: job.workflowId,
          selectedOutputNodeId:
            job.selectedOutputNodeId ??
            findClipById(timeline.getState().clips, job.clipId)
              ?.selectedOutputNodeId
        },
        true
      );
    }
  }, [activeJobIdsKey, sequenceId, timeline]);
};

interface UseGenerateClipResult {
  generateClip: () => Promise<void>;
  cancelClipGeneration: () => Promise<void>;
  isActive: boolean;
  isGenerating: boolean;
  isQueued: boolean;
  isFailed: boolean;
  /**
   * Whether the clip has everything it needs to start a generation — a bound
   * workflow for workflow clips, or a valid prompt/model (plus source/voice
   * where required) for direct-gen clips. The single source of truth for both
   * the prompt panel's primary button and the action toolbar's generate icon.
   */
  canGenerate: boolean;
  currentJobId?: string;
}

export const useGenerateClip = (clipId: string): UseGenerateClipResult => {
  const timeline = useTimelineStoreApi();
  const clip = useTimelineStore((state) => findClipById(state.clips, clipId));
  const sequenceId = useTimelineStore((state) => state.sequenceId);
  const patchClip = useTimelineStore((state) => state.patchClip);
  const jobState = useTimelineGenerationStore(
    (state) => state.clipJobs[clipJobKey(sequenceId, clipId)]
  );

  const registerJob = useTimelineGenerationStore((state) => state.registerJob);
  const clearJob = useTimelineGenerationStore((state) => state.clearJob);
  const directGen = useTimelineDirectGenJob();

  // Direct-gen clips skip the workflow runner and `TimelineGenerationStore`
  // entirely — status is driven straight from the RPC response and reflected
  // on `clip.status` (which also covers jobs started elsewhere, e.g. the
  // AddClipMenu, since they patch the same clip status).
  const isDirectGen = isDirectGenKind(clip?.bindingKind);
  const isDirectGenActive =
    isDirectGen && (clip?.status === "queued" || clip?.status === "generating");
  const isDirectGenFailed = isDirectGen && clip?.status === "failed";

  const canGenerate = !clip
    ? false
    : isDirectGen
      ? !!clip.provider &&
        !!clip.model &&
        (clip.prompt ?? "").trim().length > 0 &&
        (clip.bindingKind !== "image-to-image" || !!clip.sourceClipId) &&
        (clip.bindingKind !== "image-to-video" || !!clip.sourceClipId)
      : !!clip.workflowId;

  const generateClip = useCallback(async () => {
    if (!clip) {
      throw new Error("Clip not found");
    }

    if (isDirectGenKind(clip.bindingKind)) {
      await directGen.start(clip.id);
      return;
    }

    const workflowId = clip.workflowId;
    if (!workflowId) {
      throw new Error("Clip is not bound to a workflow");
    }

    // Single-flight per clip: if a job is already queued or running for this
    // clip, do nothing. Without this guard a rapid double-click registers a
    // second job that overwrites the first in the store, orphans the local
    // subscription, and leaves the original job running on the server.
    // `startingClips` covers the async window before registerJob runs.
    const startingSequence = timeline.getState().sequenceId;
    const jobKey = clipJobKey(startingSequence, clip.id);
    if (startingClips.has(jobKey)) {
      return;
    }
    const existing = useTimelineGenerationStore.getState().clipJobs[jobKey];
    if (existing && (existing.status === "queued" || existing.status === "running")) {
      return;
    }

    startingClips.add(jobKey);
    // Frozen before the first await: edits made while the run is out must not
    // be recorded as what was submitted.
    const submittedParamOverrides = clip.paramOverrides
      ? { ...clip.paramOverrides }
      : {};
    const submittedDependencyHash = clip.dependencyHash;
    patchClip(clip.id, { status: "queued" });
    try {
      const workflow = await queryClient.fetchQuery({
        queryKey: workflowQueryKey(workflowId),
        queryFn: () => fetchWorkflowById(workflowId),
        staleTime: 0
      });

      const graphNodes = workflow.graph?.nodes ?? [];
      const graphEdges = workflow.graph?.edges ?? [];
      const nodes = graphNodes.map((node: WorkflowGraphNode) =>
        graphNodeToReactFlowNode(workflow, node)
      );
      const edges = graphEdges.map(graphEdgeToReactFlowEdge);

      const runnerStore = getWorkflowRunnerStore(workflowId);
      // Use the id run() returns, not runnerStore.job_id: when the runner is
      // already busy the run is queued under a fresh id while the store keeps
      // pointing at the active run, so reading it back would subscribe this
      // clip to the wrong job and strand its updates.
      const jobId = await runnerStore
        .getState()
        .run(clip.paramOverrides ?? {}, workflow, nodes, edges, undefined, undefined, true);

      if (!jobId) {
        throw new Error("Workflow runner did not return a job id");
      }

      // The run belongs to the timeline that started it. Its completion may
      // arrive while another timeline is active, and must land on this one.
      registerJob(clip.id, jobId, workflowId, {
        timeline,
        sequenceId: startingSequence,
        selectedOutputNodeId: clip.selectedOutputNodeId,
        submitted: {
          paramOverrides: submittedParamOverrides,
          dependencyHash: submittedDependencyHash
        }
      });
      await subscribeJob(
        jobId,
        {
          clipId: clip.id,
          sequenceId: startingSequence,
          workflowId,
          selectedOutputNodeId: clip.selectedOutputNodeId
        },
        false
      );
    } catch (error) {
      // Roll back the optimistic "queued" status unless a job actually got
      // registered (then its own lifecycle owns the status).
      if (timeline.getState().sequenceId === startingSequence && !useTimelineGenerationStore.getState().clipJobs[jobKey]) {
        patchClip(clip.id, { status: deriveIdleClipStatus(clip) });
      }
      throw error;
    } finally {
      startingClips.delete(jobKey);
    }
  }, [clip, registerJob, directGen, patchClip, timeline]);

  const cancelClipGeneration = useCallback(async () => {
    if (isDirectGen) {
      directGen.cancel(clipId);
      return;
    }

    if (!jobState?.jobId) {
      return;
    }

    await trpcClient.jobs.cancel.mutate({ id: jobState.jobId });
    unsubscribeJob(jobState.jobId);
    const owner = getJobTimeline(jobState.jobId);
    if (useTimelineGenerationStore.getState().getClipJobState(clipId, jobState.sequenceId)?.jobId !== jobState.jobId) {
      return;
    }
    clearJob(clipId, jobState.sequenceId, jobState.jobId);
    const currentClip = findClipById(owner?.getState().clips ?? [], clipId);
    if (owner && currentClip) {
      owner.getState().patchClip(clipId, { status: deriveIdleClipStatus(currentClip) });
    }
  }, [
    isDirectGen,
    directGen,
    jobState?.jobId,
    jobState?.sequenceId,
    clearJob,
    clipId
  ]);

  if (isDirectGen) {
    return {
      generateClip,
      cancelClipGeneration,
      isActive: isDirectGenActive,
      isGenerating: clip?.status === "generating",
      isQueued: clip?.status === "queued",
      isFailed: isDirectGenFailed,
      canGenerate,
      currentJobId: undefined
    };
  }

  return {
    generateClip,
    cancelClipGeneration,
    isActive: jobState?.status === "queued" || jobState?.status === "running",
    isGenerating: jobState?.status === "running",
    isQueued: jobState?.status === "queued",
    isFailed: jobState?.status === "failed",
    canGenerate,
    currentJobId: jobState?.jobId
  };
};

export default useGenerateClip;
