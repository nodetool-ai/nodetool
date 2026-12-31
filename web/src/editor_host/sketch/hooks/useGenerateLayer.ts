/**
 * useGenerateLayer — drives generated-layer execution through WorkflowRunner.
 *
 * Mirrors the Timeline's useGenerateClip:
 *  1. Fetch the bound workflow (TanStack Query cache).
 *  2. Run it via the global WorkflowRunner store keyed by workflow id.
 *  3. Subscribe to the resulting job over GlobalWebSocketManager and forward
 *     status / progress / errors into StatusStore / ResultsStore / ErrorStore
 *     and SketchGenerationStore.
 *  4. On success, resolve the output asset id and append a server-side
 *     LayerVersion via tRPC (`sketch.versions.append`); the consumer is
 *     notified through `onComplete` so it can update the layer raster, set
 *     `lastGeneratedHash`, and refresh `imageReference`.
 *  5. On failure, surface the node-level error and arm the retry path.
 */

import { useCallback } from "react";
import { trpcClient } from "../../../trpc/client";
import { queryClient } from "../../../queryClient";
import {
  fetchWorkflowById,
  workflowQueryKey
} from "../../../serverState/useWorkflow";
import { useSketchGenerationStore } from "../stores/SketchGenerationStore";
import {
  getActiveSketchInstance,
  useSketchInstance,
  type SketchInstance
} from "../stores/SketchInstance";
import { useAssetStore } from "../../../stores/AssetStore";
import { getAssetUrl } from "../../../utils/assetHelpers";
import { getWorkflowRunnerStore } from "../../../stores/WorkflowRunner";
import { graphNodeToReactFlowNode } from "../../../stores/graphNodeToReactFlowNode";
import { graphEdgeToReactFlowEdge } from "../../../stores/graphEdgeToReactFlowEdge";
import type { Node as WorkflowGraphNode } from "../../../stores/ApiTypes";
import useStatusStore from "../../../stores/StatusStore";
import useResultsStore from "../../../stores/ResultsStore";
import useErrorStore from "../../../stores/ErrorStore";
import { normalizeOutputUpdateValue, isOutputUpdate } from "../../../stores/outputUpdateValue";
import {
  globalWebSocketManager,
  WebSocketMessage
} from "../../../lib/websocket/GlobalWebSocketManager";
import { extractAssetId } from "../../../stores/outputAssetId";
import { isNumber, isObjectLike, isString } from "../../../utils/typePredicates";

/**
 * Snapshot of the binding fields needed to generate a layer. Supplied by
 * the caller (which owns binding storage; see NOD-323 for the persisted
 * binding store).
 */
interface LayerGenerationBinding {
  documentId: string;
  layerId: string;
  workflowId: string;
  selectedOutputNodeId?: string;
  paramOverrides?: Record<string, unknown>;
  dependencyHash?: string;
  /** workflow.updated_at at submission time; recorded on the LayerVersion. */
  workflowUpdatedAt?: string;
  locked?: boolean;
}

/**
 * The editor a generation writes its result into. An inactive workspace tab
 * stays mounted but leaves the activation stack, so a job that settles after
 * a tab switch must not resolve the stores through `getState()` then.
 */
export type LayerGenerationTarget = Pick<SketchInstance, "session" | "canvasRef">;

interface LayerGenerationCompletion {
  jobId: string;
  assetId: string;
  versionId: string;
  dependencyHash: string;
  workflowUpdatedAt: string;
}

interface JobSubscriptionContext {
  target: LayerGenerationTarget;
  layerId: string;
  documentId: string;
  workflowId: string;
  selectedOutputNodeId?: string;
  dependencyHash?: string;
  workflowUpdatedAt?: string;
  paramOverridesSnapshot?: Record<string, unknown>;
  onComplete?: (info: LayerGenerationCompletion) => void;
  onFailed?: (errorMessage: string) => void;
  /**
   * Fired once on every terminal job state, including the ones that produce no
   * version (no dependency hash to record against, or a cancellation). A batch
   * driver waits on this; `onComplete` alone would hang on those paths.
   */
  onSettled?: (outcome: LayerGenerationOutcome) => void;
}

/** Terminal state of one layer generation. */
export interface LayerGenerationOutcome {
  status: "completed" | "failed" | "cancelled";
  errorMessage?: string;
}

const jobSubscriptions = new Map<string, () => void>();
const jobContexts = new Map<string, JobSubscriptionContext>();
const jobOutputs = new Map<string, unknown>();
const jobNodeErrors = new Map<string, string>();
// Single-flight per layer: covers the async window between generateLayer being
// called and registerJob writing the job into the store. Mirrors the Timeline's
// `startingClips` guard in useGenerateClip.
const startingLayers = new Set<string>();

const loadImageAsDataUrl = (url: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Failed to get canvas context"));
        return;
      }
      ctx.drawImage(img, 0, 0);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = () => reject(new Error(`Failed to load image: ${url}`));
    img.src = url;
  });

const applyAssetToLayer = async (
  target: LayerGenerationTarget,
  layerId: string,
  assetId: string
): Promise<void> => {
  const setLayerData = target.canvasRef.getState().setLayerData;
  if (!setLayerData) return;
  try {
    const asset = await useAssetStore.getState().get(assetId);
    const url = getAssetUrl(asset);
    if (!url) return;
    const dataUrl = await loadImageAsDataUrl(url);
    setLayerData(layerId, dataUrl);
  } catch (error) {
    console.warn("Failed to apply generated asset to layer", error);
  }
};

const unsubscribeJob = (jobId: string): void => {
  const unsubscribe = jobSubscriptions.get(jobId);
  if (unsubscribe) {
    unsubscribe();
    jobSubscriptions.delete(jobId);
  }
  jobContexts.delete(jobId);
  jobOutputs.delete(jobId);
  jobNodeErrors.delete(jobId);
};

export const __resetGenerateLayerSubscriptionsForTests = (): void => {
  for (const unsubscribe of jobSubscriptions.values()) {
    unsubscribe();
  }
  jobSubscriptions.clear();
  jobContexts.clear();
  jobOutputs.clear();
  jobNodeErrors.clear();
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
      useResultsStore
        .getState()
        .setProgress(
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
      useSketchGenerationStore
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
          ? (message.status as Record<string, unknown>)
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

export const handleJobMessage = async (
  jobId: string,
  message: WebSocketMessage
): Promise<void> => {
  const context = jobContexts.get(jobId);
  if (!context) {
    return;
  }

  forwardWorkflowMessage(context.workflowId, message);

  if (isOutputUpdate(message) && message.node_id === context.selectedOutputNodeId) {
    jobOutputs.set(jobId, normalizeOutputUpdateValue(message));
  }
  if (
    message.type === "node_update" &&
    isString(message.error) &&
    message.error.trim().length > 0
  ) {
    jobNodeErrors.set(jobId, message.error);
  }

  if (message.type !== "job_update") {
    return;
  }

  const status = message.status;
  const generationStore = useSketchGenerationStore.getState();

  // Sync the per-workflow runner state so a stale "running" doesn't block
  // subsequent runs. The runner only auto-subscribes when the workflow is
  // open in the editor; layer-template workflows usually aren't.
  // Gate on job_id match so a sibling job's completion doesn't reset a
  // different running job under concurrent same-workflow execution.
  if (
    status === "completed" ||
    status === "cancelled" ||
    status === "failed" ||
    status === "timed_out"
  ) {
    const runner = getWorkflowRunnerStore(context.workflowId);
    if (runner.getState().job_id === jobId) {
      runner.setState({
        state:
          status === "completed" || status === "cancelled" ? "idle" : "error",
        job_id: null
      });
    }
  }

  if (status === "queued") {
    generationStore.updateJobStatus(jobId, "queued");
    return;
  }

  if (status === "running") {
    generationStore.updateJobStatus(jobId, "running");
    return;
  }

  if (status === "completed") {
    const assetId = context.selectedOutputNodeId
      ? extractAssetId(jobOutputs.get(jobId))
      : undefined;

    // A workflow can finish with status "completed" even if a node errored
    // mid-flight (the runner reports per-node failures via node_update and
    // still emits a terminal job_update). Detect that by the missing output
    // asset and any per-node error, then surface it as a job-level failure
    // instead of silently clearing the job.
    if (!assetId) {
      const errorMessage =
        jobNodeErrors.get(jobId) ??
        "Workflow finished without producing an output asset.";
      generationStore.updateJobStatus(jobId, "failed", { errorMessage });
      context.onFailed?.(errorMessage);
      context.onSettled?.({ status: "failed", errorMessage });
      unsubscribeJob(jobId);
      return;
    }

    generationStore.updateJobStatus(jobId, "completed", { assetId });

    if (context.dependencyHash && context.workflowUpdatedAt) {
      try {
        const version = await trpcClient.sketch.versions.append.mutate({
          id: context.documentId,
          layerId: context.layerId,
          jobId,
          assetId,
          dependencyHash: context.dependencyHash,
          workflowUpdatedAt: context.workflowUpdatedAt,
          paramOverridesSnapshot: context.paramOverridesSnapshot,
          status: "success"
        });

        context.target.session.getState().recordGeneratedVersion(
          context.layerId,
          {
            version,
            dependencyHash: context.dependencyHash,
            assetId
          }
        );

        await applyAssetToLayer(context.target, context.layerId, assetId);

        context.onComplete?.({
          jobId,
          assetId,
          versionId: version.id,
          dependencyHash: context.dependencyHash,
          workflowUpdatedAt: context.workflowUpdatedAt
        });
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Failed to append version";
        useErrorStore
          .getState()
          .setError(
            context.workflowId,
            jobId,
            context.selectedOutputNodeId ?? "__job__",
            errorMessage
          );
        generationStore.updateJobStatus(jobId, "failed", { errorMessage });
        context.onFailed?.(errorMessage);
        context.onSettled?.({ status: "failed", errorMessage });
        unsubscribeJob(jobId);
        return;
      }
    }

    generationStore.clearJob(context.layerId);
    context.onSettled?.({ status: "completed" });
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
    context.onFailed?.(errorMessage);
    context.onSettled?.({ status: "failed", errorMessage });
    unsubscribeJob(jobId);
    return;
  }

  if (status === "cancelled") {
    generationStore.clearJob(context.layerId);
    context.onSettled?.({ status: "cancelled" });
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

  // Reserve the slot synchronously, before the `ensureConnection` await below,
  // so a concurrent call for the same jobId sees `has()` return true and bails
  // instead of both subscribing and leaking a listener.
  jobSubscriptions.set(jobId, () => {});
  jobContexts.set(jobId, context);

  try {
    await globalWebSocketManager.ensureConnection();
    const unsubscribe = globalWebSocketManager.subscribe(jobId, (message) => {
      void handleJobMessage(jobId, message);
    });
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

interface StartLayerGenerationOptions {
  /** The editor the layer belongs to. Defaults to the focused one. */
  target?: LayerGenerationTarget;
  onComplete?: (info: LayerGenerationCompletion) => void;
  onFailed?: (errorMessage: string) => void;
  onSettled?: (outcome: LayerGenerationOutcome) => void;
}

/**
 * Run a layer's bound workflow and subscribe to the resulting job. Returns the
 * job id, or null when the layer already has a job in flight (single-flight).
 *
 * Non-hook, so batch drivers (Re-generate Stale) get the whole flow — the job
 * subscription included — rather than re-implementing the run half and waiting
 * forever for a status nothing writes.
 */
export const startLayerGeneration = async (
  binding: LayerGenerationBinding,
  options: StartLayerGenerationOptions = {}
): Promise<string | null> => {
  // Resolved before any await, while the caller's editor is still focused.
  const target = options.target ?? getActiveSketchInstance();
  if (binding.locked) {
    throw new Error("Layer is locked");
  }
  if (!binding.workflowId) {
    throw new Error("Layer is not bound to a workflow");
  }

  // Single-flight per layer: if a job is already queued or running for this
  // layer, do nothing. Without this guard a rapid double-click registers a
  // second job that overwrites the first in the store, orphans its
  // subscription, and leaves the original job running on the server.
  // `startingLayers` covers the async window before registerJob runs.
  if (startingLayers.has(binding.layerId)) {
    return null;
  }
  const existingJob =
    useSketchGenerationStore.getState().layerJobs[binding.layerId];
  if (
    existingJob &&
    (existingJob.status === "queued" || existingJob.status === "running")
  ) {
    return null;
  }

  // No pre-run error clear: each run uses a fresh job id, so its per-job error
  // slice (keyed by workflowId, jobId, nodeId) starts empty and a stale
  // failure can't carry over. A workflow-wide clear here would wipe other
  // concurrent runs' errors, breaking run isolation.

  startingLayers.add(binding.layerId);
  try {
    const workflow = await queryClient.fetchQuery({
      queryKey: workflowQueryKey(binding.workflowId),
      queryFn: () => fetchWorkflowById(binding.workflowId),
      staleTime: 0
    });

    const graphNodes = workflow.graph?.nodes ?? [];
    const graphEdges = workflow.graph?.edges ?? [];
    const nodes = graphNodes.map((node: WorkflowGraphNode) =>
      graphNodeToReactFlowNode(workflow, node)
    );
    const edges = graphEdges.map(graphEdgeToReactFlowEdge);

    const runnerStore = getWorkflowRunnerStore(binding.workflowId);
    // Use the id run() returns, not runnerStore.job_id: when the runner is
    // already busy the run is queued under a fresh id while the store keeps
    // pointing at the active run, so reading it back would subscribe this
    // layer to the wrong job and strand its updates.
    const jobId = await runnerStore
      .getState()
      .run(binding.paramOverrides ?? {}, workflow, nodes, edges, undefined, undefined, true);

    if (!jobId) {
      throw new Error("Workflow runner did not return a job id");
    }

    useSketchGenerationStore
      .getState()
      .registerJob(binding.layerId, jobId, binding.workflowId);
    await subscribeJob(
      jobId,
      {
        target,
        layerId: binding.layerId,
        documentId: binding.documentId,
        workflowId: binding.workflowId,
        selectedOutputNodeId: binding.selectedOutputNodeId,
        dependencyHash: binding.dependencyHash,
        workflowUpdatedAt:
          binding.workflowUpdatedAt ?? workflow.updated_at ?? "",
        paramOverridesSnapshot: binding.paramOverrides,
        onComplete: options.onComplete,
        onFailed: options.onFailed,
        onSettled: options.onSettled
      },
      false
    );
    return jobId;
  } finally {
    startingLayers.delete(binding.layerId);
  }
};

interface UseGenerateLayerResult {
  generateLayer: () => Promise<void>;
  cancelLayerGeneration: () => Promise<void>;
  isActive: boolean;
  isGenerating: boolean;
  isQueued: boolean;
  isFailed: boolean;
  progress: number | undefined;
  errorMessage: string | undefined;
  currentJobId: string | undefined;
}

interface UseGenerateLayerOptions {
  binding: LayerGenerationBinding;
  onComplete?: (info: LayerGenerationCompletion) => void;
  onFailed?: (errorMessage: string) => void;
}

export const useGenerateLayer = (
  options: UseGenerateLayerOptions
): UseGenerateLayerResult => {
  const { binding, onComplete, onFailed } = options;
  const instance = useSketchInstance();
  const jobState = useSketchGenerationStore(
    (state) => state.layerJobs[binding.layerId]
  );
  const clearJob = useSketchGenerationStore((state) => state.clearJob);

  const generateLayer = useCallback(async () => {
    await startLayerGeneration(binding, {
      target: instance,
      onComplete,
      onFailed
    });
  }, [binding, instance, onComplete, onFailed]);

  const cancelLayerGeneration = useCallback(async () => {
    if (!jobState?.jobId) {
      return;
    }

    await trpcClient.jobs.cancel.mutate({ id: jobState.jobId });
    unsubscribeJob(jobState.jobId);
    clearJob(binding.layerId);
  }, [jobState?.jobId, clearJob, binding.layerId]);

  return {
    generateLayer,
    cancelLayerGeneration,
    isActive: jobState?.status === "queued" || jobState?.status === "running",
    isGenerating: jobState?.status === "running",
    isQueued: jobState?.status === "queued",
    isFailed: jobState?.status === "failed",
    progress: jobState?.progress,
    errorMessage: jobState?.errorMessage,
    currentJobId: jobState?.jobId
  };
};

export default useGenerateLayer;
