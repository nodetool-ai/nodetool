/**
 * useGenerateShot
 *
 * Per-shot generation for the Storyboard surface. Every entry point fires the
 * unified runner's `generate_media` RPC — no workflow, no job row:
 *
 *   - `generateKeyframe(boardId, shot)` — mode `image`, prompt from the shot
 *     action + board style. Entity mentions travel as `entity://<id>` tokens
 *     the server expands at generation time (name inline, descriptor block,
 *     reference image routed into the provider inputs); when the selected
 *     still model cannot edit, descriptors are seasoned client-side instead.
 *   - `generateClip(boardId, shot)` — mode `video` with the shot's keyframe as
 *     `source_asset_id` (image-to-video), timed to the linked script's takes.
 *   - `generateRevisedClip(boardId, shot, instruction)` — mode `video_edit`
 *     over the shot's rendered clip.
 *
 * All three register the request on {@link useStoryboardGenerationStore} and
 * subscribe through the shared GlobalWebSocketManager machinery so completion
 * writes the resulting ImageRef/VideoRef back to the board and settles the
 * shot status.
 */

import { compileShotPresets } from "@nodetool-ai/presets";
import { presetCatalog } from "../../lib/presets/catalog";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { assertProductionGenerationAllowed } from "@nodetool-ai/protocol";
import { modelTakesReferenceVideo } from "@nodetool-ai/timeline";
import type {
  BoardRenderContext,
  ClipTakeOrigin,
  Entity,
  ImageRef,
  Shot,
  ShotModelRef
} from "@nodetool-ai/protocol";
import {
  compileProductionCandidates,
  createMediaEditRequest,
  createMediaEditSourceContext,
  mediaEditGenerateMediaData
} from "@nodetool-ai/timeline";
import type {
  CompiledProductionCandidate,
  MediaEditRequest
} from "@nodetool-ai/timeline";
import {
  boardEntityIdsWithShots,
  clipPromptFor,
  entitiesForShot,
  injectEntities,
  keyframePrompt,
  sceneForShot,
  shotRenderMode,
  withTakeDirection
} from "@nodetool-ai/protocol";
import { globalWebSocketManager } from "../../lib/websocket/GlobalWebSocketManager";
import {
  useStoryboardStore,
  type StoryboardBoard
} from "../../stores/storyboard/StoryboardStore";
import { boardRenderContext } from "../../lib/storyboard/boardRenderContext";
import {
  applyBlockoutToClipRequest,
  type ClipBlockoutSource
} from "../../lib/storyboard/blockoutRequest";
import { toShotModelRef } from "../../lib/storyboard/shotModelRef";
import { useEntities } from "../../serverState/useEntities";
import {
  useImageModelsByProvider,
  useVideoModelsByProvider
} from "../useModelsByProvider";
import { modelMatchesTask } from "../modelTaskMatching";
import {
  stopTrackingShotRequest,
  subscribeDirectShotJob,
  unsubscribeShotJob,
  useStoryboardGenerationStore,
  type OneTakeCompletion,
  type ShotGenerationOperation,
  type ShotJobKind
} from "../../stores/storyboard/StoryboardGenerationStore";
import { fetchShotDurationSeconds } from "./useShotDuration";
import { CLIP_RESOLUTION, STILL_RESOLUTION } from "./renderSpec";
import { getErrorMessage } from "../../utils/errorHandling";
import { useLastModelStore } from "../../stores/lastModelStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { openProviderOnboarding } from "../../stores/ProviderOnboardingStore";
import { openSettingsTab } from "../../components/workspace/openPageTab";

/**
 * Shots with a start in flight, before `registerJob` marks them active in the
 * generation store. Without this, two rapid clicks (or concurrent agent
 * calls) both pass the store check and start two paid jobs, and the second
 * registration orphans the first subscription. Mirrors the timeline's
 * `startingClips` guard.
 */
const startingShots = new Set<string>();

/** True when the shot already has a queued/running job or a start in flight. */
const isShotBusy = (shotId: string): boolean => {
  if (startingShots.has(shotId)) return true;
  const job = useStoryboardGenerationStore.getState().shotJobs[shotId];
  return job?.status === "queued" || job?.status === "running";
};

export const __resetStartingShotsForTests = (): void => {
  startingShots.clear();
};

interface CancellationEpochs {
  boardEpoch: number;
  shotEpoch: number;
}

const captureCancellationEpochs = (
  boardId: string,
  shotId: string
): CancellationEpochs => {
  const state = useStoryboardGenerationStore.getState();
  return {
    boardEpoch: state.cancelEpochByBoard[boardId] ?? 0,
    shotEpoch: state.cancelEpochByShot[shotId] ?? 0
  };
};

const isCancellationTriggered = (
  boardId: string,
  shotId: string,
  captured: CancellationEpochs
): boolean => {
  const state = useStoryboardGenerationStore.getState();
  return (
    (state.cancelEpochByBoard[boardId] ?? 0) !== captured.boardEpoch ||
    (state.cancelEpochByShot[shotId] ?? 0) !== captured.shotEpoch
  );
};

/** The stored asset id behind a media ref, when it has one. */
const assetIdFromRef = (
  ref: Partial<Pick<ImageRef, "asset_id" | "uri">> | null | undefined
): string | undefined => {
  if (!ref) return undefined;
  const { asset_id: assetId, uri } = ref;
  if (assetId && assetId.length > 0) {
    return assetId;
  }
  if (uri?.startsWith("asset://")) {
    const bare = uri.slice("asset://".length);
    return bare.slice(0, bare.lastIndexOf("."));
  }
  return undefined;
};

/** Entity mentions on their own line; the server seasons the prompt with them. */
const entityTokenSuffix = (entities: Entity[]): string =>
  entities.length > 0
    ? `\n${entities.map((e) => `entity://${e.id}`).join(" ")}`
    : "";

const hasReferenceImage = (entities: Entity[]): boolean =>
  entities.some((e) => (e.reference_images?.length ?? 0) > 0);

/** The model-backed changes a shot's current still can go through. */
export type StillVariantMode =
  | "image_edit"
  | "inpaint"
  | "upscale"
  | "outpaint";

export interface StillVariantRequest {
  mode: StillVariantMode;
  model: ShotModelRef;
  /** The still the change starts from. */
  sourceAssetId: string;
  /** What to change; upscale and outpaint fall back to a generic hint. */
  prompt?: string;
  /** The painted area, for `inpaint`. */
  maskAssetId?: string;
  /** The new frame, for `outpaint`. */
  aspectRatio?: string;
  /** Source pixels to add on each side, for `outpaint`. */
  padding?: { left: number; right: number; top: number; bottom: number };
  /** Magnification, for `upscale`. */
  scale?: number;
}

/** The catalog task each change is remembered under in the model picker. */
const STILL_VARIANT_TASKS: Record<StillVariantMode, string> = {
  image_edit: "image_to_image",
  inpaint: "inpainting",
  upscale: "upscale",
  outpaint: "outpaint"
};

/** Explicit visual input override selected in the clip render dialog. */
export type ClipRenderInputOverride =
  | { mode: "still"; stillAssetId: string }
  | { mode: "references"; assetIds: readonly string[] }
  | { mode: "none" };

/** What a single clip render may set beyond its model. */
export interface ClipRenderOptions {
  /** Output resolution, e.g. "720p". Defaults to {@link CLIP_RESOLUTION}. */
  resolution?: string;
  /**
   * The Blockout clip linked to the shot on a timeline. A model that takes a
   * reference video is sent its reference render, and any other model gets
   * the camera move as prompt text (`applyBlockoutToClipRequest`).
   */
  blockout?: ClipBlockoutSource;
  /**
   * Explicit still or reference selection chosen in the clip render dialog.
   * When omitted, the shot's own render mode and cast decide the input.
   */
  inputOverride?: ClipRenderInputOverride;
  /** Render a new take: its direction joins the prompt. */
  take?: ClipTakeOrigin;
}

interface UseGenerateShotResult {
  generateKeyframe: (
    boardId: string,
    shot: Shot,
    model?: ShotModelRef,
    batchId?: string
  ) => Promise<void>;
  generateClip: (
    boardId: string,
    shot: Shot,
    model?: ShotModelRef,
    batchId?: string,
    options?: ClipRenderOptions
  ) => Promise<void>;
  generateRevisedClip: (
    boardId: string,
    shot: Shot,
    instruction: string,
    model?: ShotModelRef
  ) => Promise<void>;
  generateStillVariant: (
    boardId: string,
    shot: Shot,
    request: StillVariantRequest
  ) => Promise<void>;
  /**
   * Send a prepared one-take `generate_media` request as `shot`'s clip job.
   * On completion the clip becomes the shot's clip and `oneTake` covers the
   * rest of the board with windows of it.
   */
  startOneTakeClip: (
    boardId: string,
    shot: Shot,
    data: Record<string, unknown>,
    oneTake: OneTakeCompletion,
    take?: ClipTakeOrigin
  ) => Promise<void>;
  retryFailedRequest: (requestId: string, batchId?: string) => Promise<void>;
}

export const useGenerateShot = (): UseGenerateShotResult => {
  const { t } = useTranslation();
  const registerJob = useStoryboardGenerationStore(
    (state) => state.registerJob
  );
  const recordStartFailure = useStoryboardGenerationStore(
    (state) => state.recordStartFailure
  );
  // Library entities; a board's `entityIds` picks which ones season prompts.
  const { data: allEntities } = useEntities();
  // Model catalogs, for checking whether the selected model can take entity
  // reference images (image_to_image support).
  const { models: imageModels } = useImageModelsByProvider();
  const { models: videoModels } = useVideoModelsByProvider();

  /**
   * Upgrade the shot-failure toast with an actionable one-click fix when a
   * video model is missing, unavailable, or incompatible. Uses the same
   * `dedupeKey` as `recordStartFailure` so the user gets one crisp toast with
   * a direct recovery button instead of two notifications.
   */
  const notifyClipModelFix = useCallback(
    (
      boardId: string,
      shotId: string,
      message: string,
      clearStaleModel: boolean
    ) => {
      const hasVideoModels = videoModels.length > 0;
      useNotificationStore.getState().addNotification({
        type: "error",
        alert: true,
        dismissable: true,
        dedupeKey: `storyboard-shot-failed:${shotId}`,
        replaceExisting: true,
        content: message,
        action: hasVideoModels
          ? {
              label: t("screens4_20.storyboard.errors.chooseModelAction", {
                defaultValue: "Choose model"
              }),
              onClick: () => {
                if (clearStaleModel) {
                  useStoryboardStore
                    .getState()
                    .updateShot(boardId, shotId, { clip_model: undefined });
                }
                openSettingsTab("providers", "default-models");
              }
            }
          : {
              label: t("screens4_20.storyboard.errors.connectProviderAction", {
                defaultValue: "Connect a provider"
              }),
              onClick: () => {
                openProviderOnboarding({
                  capability: "text_to_video",
                  reason: message
                });
              }
            }
      });
    },
    [t, videoModels.length]
  );

  const boardEntities = useCallback(
    (entityIds: readonly string[] | undefined): Entity[] => {
      if (!entityIds || entityIds.length === 0 || !allEntities) {
        return [];
      }
      const byId = new Map(allEntities.map((e) => [e.id, e]));
      return entityIds
        .map((id) => byId.get(id))
        .filter((e): e is Entity => !!e);
    },
    [allEntities]
  );

  /**
   * The board settings a render record is taken from.
   *
   * `style_entity_id` is derived here rather than in the generation store: the
   * board holds entity ids, and the kinds live in the entity query this hook
   * already has. `setStylePreset` keeps at most one `style` entity on a board,
   * so the first match is the board's style.
   */
  const renderContext = useCallback(
    (board: StoryboardBoard | undefined, shot?: Shot): BoardRenderContext =>
      boardRenderContext(board, allEntities ?? [], shot),
    [allEntities]
  );

  /** Fire one direct-generation request and track it on the shot. */
  const startDirectGeneration = useCallback(
    async (
      boardId: string,
      shot: Shot,
      kind: ShotJobKind,
      data: Record<string, unknown>,
      board?: BoardRenderContext,
      mediaEdit?: MediaEditRequest,
      production?: CompiledProductionCandidate,
      batchId?: string,
      acceptedShotStatusOverride?: Shot["status"],
      oneTake?: OneTakeCompletion,
      capturedEpochs?: CancellationEpochs,
      take?: ClipTakeOrigin
    ): Promise<void> => {
      const epochs =
        capturedEpochs ?? captureCancellationEpochs(boardId, shot.id);
      if (isCancellationTriggered(boardId, shot.id, epochs)) {
        return;
      }
      // Single-flight per shot: skip when a job is active or a start is
      // already in the pre-registration window.
      if (!production && isShotBusy(shot.id)) {
        return;
      }
      startingShots.add(shot.id);
      const requestId = production?.identity.requestId ?? crypto.randomUUID();
      const acceptedShotStatus =
        acceptedShotStatusOverride ??
        (mediaEdit || production || take
          ? useStoryboardStore
              .getState()
              .getBoard(boardId)
              ?.shots.find((candidate) => candidate.id === shot.id)?.status
          : undefined);
      let registered = false;
      try {
        if (isCancellationTriggered(boardId, shot.id, epochs)) {
          return;
        }
        const operation: ShotGenerationOperation = {
          data,
          ...(board && { render: { shot, board } }),
          ...(mediaEdit && { mediaEdit }),
          ...(acceptedShotStatus && { acceptedShotStatus }),
          ...(production && { production }),
          ...(oneTake && { oneTake }),
          ...(take && { take })
        };
        registerJob(
          shot.id,
          boardId,
          requestId,
          kind,
          board ? { shot, board } : undefined,
          mediaEdit,
          acceptedShotStatus,
          production,
          operation,
          batchId
        );
        registered = true;
        // Watched from the send, not only from a reattach. A socket that
        // drops and reconnects without a reload — a network blip — leaves the
        // reply addressed to a server session that is gone, exactly as a
        // reload does, and nothing re-runs reattachment in that case. The row
        // is the authority; the subscription just gets there faster.
        try {
          await subscribeDirectShotJob(requestId, {
            shotId: shot.id,
            boardId,
            kind,
            mediaEdit,
            acceptedShotStatus,
            production,
            oneTake,
            take
          });
          if (isCancellationTriggered(boardId, shot.id, epochs)) {
            stopTrackingShotRequest(requestId);
            unsubscribeShotJob(requestId);
            return;
          }
          await globalWebSocketManager.send({
            command: "generate_media",
            request_id: requestId,
            data
          });
        } catch (error) {
          if (isCancellationTriggered(boardId, shot.id, epochs)) {
            stopTrackingShotRequest(requestId);
            unsubscribeShotJob(requestId);
            return;
          }
          // Keep the original registered request as the one failed receipt.
          // Its immutable operation is the retry source; replacing it with an
          // unstarted row would orphan a permanently-running receipt.
          useStoryboardGenerationStore
            .getState()
            .updateJobStatus(requestId, "failed", {
              errorMessage: getErrorMessage(
                error,
                production
                  ? "Could not submit the production candidate."
                  : "Could not submit the render."
              )
            });
          unsubscribeShotJob(requestId);
          throw error;
        }
      } catch (error) {
        // A start that throws has no job and therefore no message stream to
        // report on: record the reason on the shot so the card and a toast
        // can show it, then rethrow for callers that await (the agent tools).
        if (!registered && !production) {
          recordStartFailure(
            shot.id,
            boardId,
            kind,
            getErrorMessage(error, "Could not start the render."),
            mediaEdit,
            acceptedShotStatus
          );
        }
        throw error;
      } finally {
        startingShots.delete(shot.id);
      }
    },
    [registerJob, recordStartFailure]
  );

  const generateKeyframe = useCallback(
    async (
      boardId: string,
      shot: Shot,
      modelOverride?: ShotModelRef,
      batchId?: string
    ): Promise<void> => {
      assertProductionGenerationAllowed(shot.production, "text_to_image");
      const board = useStoryboardStore.getState().getBoard(boardId);
      const model = modelOverride ?? shot.still_model ?? board?.imageModel;
      const style = board?.style ?? "";
      const aspectRatio = board?.aspectRatio ?? "16:9";
      const entities = entitiesForShot(
        shot,
        boardEntities(boardEntityIdsWithShots(board?.entityIds ?? [], [shot]))
      );
      const entityIds = entities.map((e) => e.id);
      // Entities with reference images ride as `entity://` tokens when the
      // board's still model can edit — or while its catalog entry has not
      // loaded yet, in which case the server checks image_to_image support
      // before routing the bytes. A catalog model known to lack image_to_image
      // gets descriptors seasoned client-side only.
      const stillModel = model?.id
        ? imageModels.find(
            (candidate) =>
              candidate.id === model.id && candidate.provider === model.provider
          )
        : undefined;
      const useEditModel =
        hasReferenceImage(entities) &&
        (stillModel === undefined
          ? true
          : !!stillModel.supported_tasks?.includes("image_to_image"));
      const compiled = compileShotPresets(shot, board?.look_preset_ids ?? [], {
        catalog: presetCatalog,
        modelId: model?.id ?? "",
        mode: "image"
      });
      const basePrompt = keyframePrompt(shot, {
        ...(compiled.context.compiledCamera && { compiledCamera: { ...compiled.context.compiledCamera, clause: "" } }),
        scene: sceneForShot(shot, board?.screenplay?.scenes),
        style
      });
      const prompt =
        useEditModel && entities.length > 0
          ? `${basePrompt}${entityTokenSuffix(entities)}`
          : entityIds.length > 0
            ? injectEntities(basePrompt, entities, entityIds).prompt
            : basePrompt;

      const normalizedBatchId = batchId?.trim();
      const data: Record<string, unknown> = {
        ...(compiled.applied.length > 0 && { preset_ids: compiled.applied }),
        mode: "image",
        prompt,
        aspect_ratio: aspectRatio,
        resolution: STILL_RESOLUTION,
        variations: 1,
        ...(normalizedBatchId && {
          batch_id: normalizedBatchId,
          storyboard_id: boardId
        })
      };
      const shotModel = model ? toShotModelRef(model) : undefined;
      if (shotModel) {
        data.provider = shotModel.provider;
        data.model = shotModel.id;
        useStoryboardStore
          .getState()
          .updateShot(boardId, shot.id, { still_model: shotModel });
        useLastModelStore.getState().remember("image", {
          provider: shotModel.provider,
          model: shotModel.id
        });
      }
      const renderShot = shotModel ? { ...shot, still_model: shotModel } : shot;
      await startDirectGeneration(
        boardId,
        renderShot,
        "keyframe",
        data,
        renderContext(board, renderShot),
        undefined,
        undefined,
        batchId
      );
    },
    [startDirectGeneration, boardEntities, imageModels, renderContext]
  );

  const generateClip = useCallback(
    async (
      boardId: string,
      shot: Shot,
      modelOverride?: ShotModelRef,
      batchId?: string,
      options?: ClipRenderOptions
    ): Promise<void> => {
      assertProductionGenerationAllowed(shot.production, "text_to_video");
      if (isShotBusy(shot.id)) {
        return;
      }
      const epochs = captureCancellationEpochs(boardId, shot.id);
      const board = useStoryboardStore.getState().getBoard(boardId);
      const model = modelOverride ?? shot.clip_model ?? board?.videoModel;
      const inputOverride = options?.inputOverride;
      const renderMode =
        inputOverride?.mode === "still"
          ? "keyframe"
          : inputOverride?.mode === "references"
            ? "reference"
            : inputOverride?.mode === "none"
              ? "direct"
              : shotRenderMode(shot);
      const selectedModel = videoModels.find(
        (candidate) =>
          candidate.id === model?.id && candidate.provider === model.provider
      );
      if (model && !selectedModel) {
        const message = t(
          "screens4_20.storyboard.errors.rememberedClipModelUnavailable",
          {
            model: model.name ?? model.id,
            defaultValue:
              "The remembered clip model {{model}} is no longer available. Choose another model."
          }
        );
        recordStartFailure(shot.id, boardId, "clip", message);
        notifyClipModelFix(boardId, shot.id, message, true);
        throw new Error(message);
      }
      let sourceAssetId: string | undefined;
      if (inputOverride?.mode === "still") {
        sourceAssetId = inputOverride.stillAssetId;
      } else if (!inputOverride && renderMode === "keyframe") {
        if (!shot.keyframe) {
          throw new Error(
            t("screens4_20.storyboard.errors.missingKeyframe", {
              defaultValue:
                "Shot has no keyframe to animate. Generate a still first, or set its render mode to direct."
            })
          );
        }
        sourceAssetId = assetIdFromRef(shot.keyframe);
        if (!sourceAssetId) {
          throw new Error(
            t("screens4_20.storyboard.errors.missingStillAsset", {
              defaultValue:
                "The shot's still has no stored asset to animate. Generate a still first."
            })
          );
        }
      }
      const aspectRatio = board?.aspectRatio ?? "16:9";
      // A board linked to a script renders each shot as long as the takes it
      // covers, so the clip holds its voiceover (design §2.3).
      const durationSeconds = await fetchShotDurationSeconds(
        board?.screenplay?.script_id,
        shot
      );
      if (isCancellationTriggered(boardId, shot.id, epochs)) {
        return;
      }
      const compiled = compileShotPresets(shot, board?.look_preset_ids ?? [], {
        catalog: presetCatalog,
        modelId: model?.id ?? "",
        mode:
          renderMode === "keyframe"
            ? "image_to_video"
            : renderMode === "reference"
              ? "reference_to_video"
              : "video"
      });
      const prompt = clipPromptFor(
        shot,
        {
          ...(compiled.context.compiledCamera && { compiledCamera: { ...compiled.context.compiledCamera, clause: "" } }),
          scene: sceneForShot(shot, board?.screenplay?.scenes),
          style: board?.style ?? ""
        },
        renderMode
      );
      const entities = entitiesForShot(
        shot,
        boardEntities(boardEntityIdsWithShots(board?.entityIds ?? [], [shot]))
      );
      const entityIds = entities.map((entity) => entity.id);
      const referenceAssetIds =
        inputOverride?.mode === "references"
          ? [...new Set(inputOverride.assetIds)]
          : inputOverride
            ? []
            : [
                ...new Set(
                  [
                    ...(renderMode === "reference"
                      ? entities
                          .flatMap((entity) => entity.reference_images ?? [])
                          .map(assetIdFromRef)
                      : []),
                    ...(board?.creativeContext?.reference_bindings ?? []).map(
                      (binding) => binding.asset_id
                    )
                  ].filter((id): id is string => id !== undefined)
                )
              ];
      const referenceBindings = inputOverride
        ? []
        : [
            ...(board?.creativeContext?.reference_bindings ?? []),
            ...(shot.production?.reference_bindings ?? [])
          ];
      const productionCandidates = compileProductionCandidates({
        batchId: batchId ?? crypto.randomUUID(),
        destinationId: shot.id,
        destinationKind: "storyboard_shot",
        operation: "initial_generation",
        prompt,
        requirement: shot.production,
        entityIds,
        ...(referenceAssetIds.length > 0 && { referenceAssetIds }),
        ...(referenceBindings.length > 0 && { referenceBindings }),
        ...(model != null && {
          provider: model.provider,
          model: model.id
        }),
        ...(durationSeconds !== undefined && {
          requestedDurationMs: Math.round(durationSeconds * 1000)
        }),
        routeSupport: {
          referenceToVideo: true,
          audioDrivenPerformance: false
        }
      });
      // A shot with no mode set renders from its entities' reference images.
      // With none to send it renders from the prompt, never from the still.
      const nothingToReference =
        !inputOverride &&
        renderMode === "reference" &&
        productionCandidates[0]?.referenceAssetIds.length === 0;
      if (nothingToReference && shot.render_mode !== undefined) {
        throw new Error(
          t("screens4_20.storyboard.errors.missingReferenceImage", {
            defaultValue:
              "Reference mode requires at least one resolved reference image."
          })
        );
      }
      const blockout = options?.blockout;
      // A Blockout reference rides the reference route whatever the shot's
      // own render mode is, when the model declares it takes reference video.
      const blockoutReference =
        blockout?.referenceAssetId !== undefined &&
        modelTakesReferenceVideo(selectedModel?.supported_tasks);
      const productionRoute = blockoutReference
        ? "reference_to_video"
        : inputOverride?.mode === "references"
          ? "reference_to_video"
          : inputOverride
            ? undefined
            : productionCandidates[0]?.executionRoute;
      const requiredTask =
        productionRoute === "reference_to_video"
          ? "reference_to_video"
          : renderMode === "direct" || nothingToReference
            ? "text_to_video"
            : "image_to_video";
      if (
        selectedModel &&
        !modelMatchesTask(selectedModel.supported_tasks, requiredTask)
      ) {
        const message = t(
          "screens4_20.storyboard.errors.unsupportedClipTask",
          {
            task: requiredTask.replaceAll("_", " "),
            defaultValue:
              "Choose a clip model that supports {{task}} for this shot."
          }
        );
        recordStartFailure(shot.id, boardId, "clip", message);
        notifyClipModelFix(boardId, shot.id, message, false);
        throw new Error(message);
      }
      let data: Record<string, unknown> = {
        ...(compiled.applied.length > 0 && { preset_ids: compiled.applied }),
        mode: "video",
        prompt: withTakeDirection(
          `${productionCandidates[0]?.snapshot.prompt ?? prompt}${entityTokenSuffix(entities)}`,
          options?.take?.direction ?? ""
        ),
        aspect_ratio: aspectRatio,
        resolution: options?.resolution ?? CLIP_RESOLUTION,
        variations: 1
      };
      if (productionRoute === "reference_to_video") {
        const refIds =
          inputOverride?.mode === "references"
            ? referenceAssetIds
            : (productionCandidates[0]?.referenceAssetIds ?? []);
        data.reference_images = refIds.map((assetId) => ({
          type: "image",
          asset_id: assetId
        }));
        data.capability = "reference_to_video";
      }
      if (sourceAssetId && productionRoute !== "reference_to_video") {
        data.source_asset_id = sourceAssetId;
      }
      if (blockout) {
        data = applyBlockoutToClipRequest({
          data,
          blockout,
          supportedTasks: selectedModel?.supported_tasks,
          referenceImageAssetIds: [
            ...(productionCandidates[0]?.referenceAssetIds ?? []),
            ...entities
              .flatMap((entity) => entity.reference_images ?? [])
              .map(assetIdFromRef)
              .filter((id): id is string => id !== undefined),
            ...(sourceAssetId ? [sourceAssetId] : [])
          ]
        }).data;
      }
      const requestedDurationMs =
        productionCandidates[0]?.snapshot.requestedDurationMs;
      if (requestedDurationMs !== undefined) {
        data.duration = requestedDurationMs / 1000;
      }
      const shotModel = model ? toShotModelRef(model) : undefined;
      if (shotModel) {
        data.provider = shotModel.provider;
        data.model = shotModel.id;
        useStoryboardStore
          .getState()
          .updateShot(boardId, shot.id, { clip_model: shotModel });
        useLastModelStore.getState().remember("video", {
          provider: shotModel.provider,
          model: shotModel.id
        });
        useLastModelStore.getState().rememberForTask("video", requiredTask, {
          provider: shotModel.provider,
          model: shotModel.id
        });
      }
      const renderShot = shotModel ? { ...shot, clip_model: shotModel } : shot;
      await Promise.all(
        productionCandidates.map((production) =>
          startDirectGeneration(
            boardId,
            renderShot,
            "clip",
            data,
            {
              ...renderContext(board, renderShot),
              ...(blockout && {
                blockout_reference_hash: blockout.referenceHash
              })
            },
            undefined,
            production,
            production.identity.batchId,
            undefined,
            undefined,
            epochs,
            options?.take
          )
        )
      );
    },
    [
      startDirectGeneration,
      boardEntities,
      renderContext,
      videoModels,
      recordStartFailure,
      notifyClipModelFix,
      t
    ]
  );

  const generateRevisedClip = useCallback(
    async (
      boardId: string,
      shot: Shot,
      instruction: string,
      modelOverride?: ShotModelRef
    ): Promise<void> => {
      assertProductionGenerationAllowed(shot.production, "video_to_video");
      // Check before building the edit snapshot or running any preflight. An
      // agent call can reach this path while an ordinary render is already
      // active; its failure must not replace that render's job or pending row.
      if (isShotBusy(shot.id)) {
        return;
      }
      const epochs = captureCancellationEpochs(boardId, shot.id);
      const prompt = instruction.trim();
      const board = useStoryboardStore.getState().getBoard(boardId);
      const acceptedShotStatus = board?.shots.find(
        (candidate) => candidate.id === shot.id
      )?.status;
      const model = modelOverride ?? shot.clip_model ?? board?.videoModel;
      const sourceAssetId = assetIdFromRef(shot.clip);
      let durationSeconds = shot.clip?.duration;
      if (durationSeconds === undefined && shot.clip) {
        try {
          durationSeconds = await fetchShotDurationSeconds(
            board?.screenplay?.script_id,
            shot
          );
        } catch {
          // The failure is recorded below with the captured edit inputs.
          durationSeconds = undefined;
        }
      }
      // The duration lookup yields to other generation entry points. Recheck
      // before any preflight failure can record a revision and replace an
      // ordinary render that started while the lookup was pending.
      if (
        isCancellationTriggered(boardId, shot.id, epochs) ||
        isShotBusy(shot.id)
      ) {
        return;
      }
      const capturedDurationMs =
        typeof durationSeconds === "number" && Number.isFinite(durationSeconds)
          ? durationSeconds * 1000
          : 0;
      // Build the retry record before preflight validation. Invalid values are
      // intentionally retained as a snapshot for inspection and retry. The
      // validated request below is the only value sent to the provider.
      const capturedMediaEdit = createMediaEditRequest({
        sourceContext: {
          sequenceId: boardId,
          clipId: shot.id,
          sourceAssetId: sourceAssetId ?? "",
          sourceStartMs: 0,
          sourceEndMs: capturedDurationMs,
          timelineStartMs: 0,
          timelineDurationMs: capturedDurationMs,
          speedMultiplier: 1
        },
        instruction: prompt,
        provider: model?.provider ?? "",
        model: model?.id ?? ""
      });
      const failPreflight = (
        message: string,
        clipModelFix?: { clearStaleModel: boolean }
      ): never => {
        recordStartFailure(
          shot.id,
          boardId,
          "clip",
          message,
          capturedMediaEdit,
          acceptedShotStatus
        );
        if (clipModelFix) {
          notifyClipModelFix(
            boardId,
            shot.id,
            message,
            clipModelFix.clearStaleModel
          );
        }
        throw new Error(message);
      };
      if (!shot.clip) {
        return failPreflight(
          t("screens4_20.storyboard.errors.missingClipToRevise", {
            defaultValue: "Shot has no clip to revise — generate one first."
          })
        );
      }
      if (prompt.length === 0) {
        return failPreflight(
          t("screens4_20.storyboard.errors.missingRevisionInstruction", {
            defaultValue: "A revision instruction is required."
          })
        );
      }
      if (!sourceAssetId) {
        return failPreflight(
          t("screens4_20.storyboard.errors.missingClipAsset", {
            defaultValue:
              "The shot's clip has no stored asset to revise. Render it again."
          })
        );
      }
      if (!model) {
        const message = t(
          "screens4_20.storyboard.errors.missingVideoModelToRevise",
          {
            defaultValue: "Choose a video model before revising this shot."
          }
        );
        return failPreflight(message, { clearStaleModel: false });
      }
      const selectedModel = videoModels.find(
        (candidate) =>
          candidate.id === model.id && candidate.provider === model.provider
      );
      if (videoModels.length > 0 && !selectedModel) {
        const message = t(
          "screens4_20.storyboard.errors.rememberedClipModelUnavailable",
          {
            model: model.name ?? model.id,
            defaultValue:
              "The remembered clip model {{model}} is no longer available. Choose another model."
          }
        );
        return failPreflight(message, { clearStaleModel: true });
      }
      if (
        selectedModel &&
        !modelMatchesTask(selectedModel.supported_tasks, "video_to_video")
      ) {
        const message = t(
          "screens4_20.storyboard.errors.unsupportedVideoToVideo",
          {
            defaultValue:
              "Choose a clip model that supports video to video for this shot."
          }
        );
        return failPreflight(message, { clearStaleModel: false });
      }
      if (!durationSeconds || !Number.isFinite(durationSeconds)) {
        const message = t(
          "screens4_20.storyboard.errors.invalidShotDuration",
          {
            defaultValue:
              "Edit video requires a positive playable shot duration."
          }
        );
        return failPreflight(message);
      }
      const source = createMediaEditSourceContext({
        sequenceId: boardId,
        clipId: shot.id,
        sourceAssetId,
        sourceStartMs: 0,
        sourceEndMs: durationSeconds * 1000,
        timelineStartMs: 0,
        timelineDurationMs: durationSeconds * 1000,
        speedMultiplier: 1
      });
      if (!source.ok) {
        return failPreflight(source.error);
      }
      const request = createMediaEditRequest({
        sourceContext: source.context,
        instruction: prompt,
        provider: model.provider,
        model: model.id
      });
      const data = mediaEditGenerateMediaData(request);
      // No render record: a revision renders the instruction over an existing
      // clip, not the shot's composed prompt, so there is nothing a later
      // board change would make it out of date with respect to. Like an
      // upload or an image-editor edit, it is never stale (PRD § 7.7.4).
      await startDirectGeneration(
        boardId,
        shot,
        "clip",
        data,
        undefined,
        request,
        undefined,
        undefined,
        undefined,
        undefined,
        epochs
      );
    },
    [startDirectGeneration, recordStartFailure, videoModels, notifyClipModelFix, t]
  );

  /**
   * Render a change of the shot's current still: an edit (optionally inside a
   * mask), an upscale, or a reframe. It runs as the shot's keyframe job, so
   * the card and the queue show it like any render, and the result lands as a
   * take beside the current still rather than replacing it.
   */
  const generateStillVariant = useCallback(
    async (
      boardId: string,
      shot: Shot,
      request: StillVariantRequest
    ): Promise<void> => {
      assertProductionGenerationAllowed(shot.production, "image_to_image");
      const board = useStoryboardStore.getState().getBoard(boardId);
      const data: Record<string, unknown> = {
        mode: request.mode,
        provider: request.model.provider,
        model: request.model.id,
        prompt: request.prompt?.trim() ?? "",
        source_asset_id: request.sourceAssetId,
        variations: 1
      };
      if (request.mode === "image_edit" || request.mode === "inpaint") {
        data.resolution = STILL_RESOLUTION;
        data.aspect_ratio = board?.aspectRatio ?? "16:9";
      }
      if (request.maskAssetId) {
        data.mask_asset_id = request.maskAssetId;
      }
      if (request.aspectRatio) {
        data.aspect_ratio = request.aspectRatio;
      }
      if (request.padding) {
        data.padding = request.padding;
      }
      if (request.scale) {
        data.scale = request.scale;
      }
      useLastModelStore
        .getState()
        .rememberForTask("image", STILL_VARIANT_TASKS[request.mode], {
          provider: request.model.provider,
          model: request.model.id
        });
      await startDirectGeneration(
        boardId,
        shot,
        "keyframe",
        data,
        renderContext(board, shot)
      );
    },
    [startDirectGeneration, renderContext]
  );

  const startOneTakeClip = useCallback(
    async (
      boardId: string,
      shot: Shot,
      data: Record<string, unknown>,
      oneTake: OneTakeCompletion,
      take?: ClipTakeOrigin
    ): Promise<void> => {
      if (isShotBusy(shot.id)) {
        throw new Error(
          t("screens4_20.storyboard.errors.firstShotAlreadyRendering", {
            defaultValue:
              "The first shot is already rendering. Wait for it to finish."
          })
        );
      }
      // No render record: the clip is compiled from the whole board, not from
      // this shot's prompt, so a later edit to the shot does not make it stale.
      await startDirectGeneration(
        boardId,
        shot,
        "clip",
        data,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        oneTake,
        undefined,
        take
      );
    },
    [startDirectGeneration, t]
  );

  const retryFailedRequest = useCallback(
    async (requestId: string, batchId?: string): Promise<void> => {
      const record =
        useStoryboardGenerationStore.getState().requestRecords[requestId];
      if (!record) {
        throw new Error(
          t("screens4_20.storyboard.errors.failedRecordUnavailable", {
            defaultValue: "The failed render record is no longer available."
          })
        );
      }
      const board = useStoryboardStore.getState().getBoard(record.boardId);
      const shot = board?.shots.find(
        (candidate) => candidate.id === record.shotId
      );
      if (!shot) {
        // Nothing left to retry: settle the record so it stops being offered.
        useStoryboardGenerationStore.getState().markRequestRetried(requestId);
        throw new Error(
          t("screens4_20.storyboard.errors.failedShotMissing", {
            defaultValue: "The shot for this failed render no longer exists."
          })
        );
      }
      const operation = record.operation;
      if (!operation) {
        if (record.mediaEdit) {
          await startDirectGeneration(
            record.boardId,
            shot,
            record.kind,
            mediaEditGenerateMediaData(record.mediaEdit),
            undefined,
            record.mediaEdit,
            undefined,
            batchId,
            record.acceptedShotStatus
          );
          useStoryboardGenerationStore.getState().markRequestRetried(requestId);
          return;
        }
        if (record.kind === "keyframe") {
          await generateKeyframe(record.boardId, shot, undefined, batchId);
        } else {
          await generateClip(record.boardId, shot, undefined, batchId);
        }
        useStoryboardGenerationStore.getState().markRequestRetried(requestId);
        return;
      }
      const retryBatchId = batchId ?? crypto.randomUUID();
      const retryRequestId = crypto.randomUUID();
      const production = operation.production
        ? {
            ...operation.production,
            identity: {
              ...operation.production.identity,
              batchId: retryBatchId,
              requestId: retryRequestId
            },
            snapshot: {
              ...operation.production.snapshot,
              batchId: retryBatchId,
              requestId: retryRequestId
            }
          }
        : undefined;
      const normalizedRetryBatchId = batchId?.trim();
      const {
        batch_id: _previousBatchId,
        storyboard_id: _previousStoryboardId,
        ...baseOperationData
      } = operation.data;
      const retryData: Record<string, unknown> =
        record.kind === "keyframe" && baseOperationData.mode === "image"
          ? {
              ...baseOperationData,
              ...(normalizedRetryBatchId && {
                batch_id: normalizedRetryBatchId,
                storyboard_id: record.boardId
              })
            }
          : operation.data;
      await startDirectGeneration(
        record.boardId,
        operation.render?.shot ?? shot,
        record.kind,
        retryData,
        operation.render?.board,
        operation.mediaEdit,
        production,
        retryBatchId,
        operation.acceptedShotStatus,
        operation.oneTake,
        undefined,
        operation.take
      );
      useStoryboardGenerationStore.getState().markRequestRetried(requestId);
    },
    [generateClip, generateKeyframe, startDirectGeneration, t]
  );

  return {
    generateKeyframe,
    generateClip,
    generateRevisedClip,
    generateStillVariant,
    startOneTakeClip,
    retryFailedRequest
  };
};

export default useGenerateShot;
