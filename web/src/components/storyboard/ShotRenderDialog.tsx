/**
 * ShotRenderDialog
 *
 * Renders one shot's still or clip with a model the creator picks here. The
 * picker opens on the model the shot would use anyway (its remembered model,
 * then the board's, then the last one picked anywhere), so confirming without
 * a change is the one-click regenerate. The render records the choice on the
 * shot, so the next regenerate uses it too. A clip render also remembers its
 * resolution, so the next clip dialog opens on it.
 */

import React, { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import AddIcon from "@mui/icons-material/AddOutlined";
import {
  boardEntityIdsWithShots,
  CLIP_RESOLUTION,
  entitiesForShot,
  shotRenderMode
} from "@nodetool-ai/protocol";
import type { Entity, Shot, ShotModelRef } from "@nodetool-ai/protocol";
import { modelTakesReferenceVideo } from "@nodetool-ai/timeline";

import ErrorBanner from "../support/ErrorBanner";
import {
  AlertBanner,
  Box,
  Caption,
  Dialog,
  EditorButton,
  FlexColumn,
  FlexRow,
  FormField,
  FormSection,
  Popover,
  SPACING,
  SelectField
} from "../ui_primitives";
import ImageModelSelect from "../properties/ImageModelSelect";
import VideoModelSelect from "../properties/VideoModelSelect";
import EntityPicker from "../entities/EntityPicker";
import EntityStillModelWarning from "./EntityStillModelWarning";
import RenderCostSummary from "./RenderCostSummary";
import SceneClipReferenceTile from "./SceneClipReferenceTile";
import {
  STILL_MODEL_TASKS,
  clipTaskForShot,
  imageValue,
  modelFieldSx,
  videoValue,
  type ClipModelTask
} from "./shotRenderModels";
import { useStoryboardStore } from "../../stores/storyboard/StoryboardStore";
import { useStoryboardRenderPrefsStore } from "../../stores/storyboard/StoryboardRenderPrefsStore";
import {
  useGenerateShot,
  type ClipRenderInputOverride
} from "../../hooks/storyboard/useGenerateShot";
import { ONE_TAKE_MAX_IMAGES } from "../../hooks/storyboard/useRenderOneTake";
import { useEntities } from "../../serverState/useEntities";
import {
  useImageModelsByProvider,
  useMediaOptions,
  useVideoModelsByProvider
} from "../../hooks/useModelsByProvider";
import { modelMatchesTask } from "../../hooks/modelTaskMatching";
import { useRenderBatchCostEstimate } from "../../hooks/storyboard/useRenderBatchCostEstimate";
import useModelPreferencesStore from "../../stores/ModelPreferencesStore";
import {
  getRememberedModel,
  getRememberedModelForTask
} from "../../stores/lastModelStore";
import type { ImageModelValue, VideoModelValue } from "../../stores/ApiTypes";
import { VIDEO_RESOLUTIONS } from "../../stores/MediaGenerationStore";
import {
  comfyWorkflowExampleName,
  isComfyWorkflowModel
} from "../../lib/storyboard/comfyWorkflowModel";
import { useOpenComfyWorkflow } from "../../hooks/storyboard/useOpenComfyWorkflow";
import type { ClipBlockoutSource } from "../../lib/storyboard/blockoutRequest";

export type ShotRenderStep = "still" | "clip";

/**
 * The Blockout clip linked to the shot on a timeline. A clip render sends its
 * reference video to a model that takes one, and its camera move as prompt
 * text to a model that does not.
 */
export interface ShotRenderBlockout {
  /** The clip's camera move as a sentence, shown before the render starts. */
  cameraMove: string;
  /** The clip's length, the length of the reference video. */
  durationMs?: number;
  /**
   * Resolve what the render sends. Renders the reference first when the model
   * takes one and the stored reference is missing or stale.
   */
  prepare: (takesReferenceVideo: boolean) => Promise<ClipBlockoutSource>;
}

interface ShotRenderDialogProps {
  boardId: string;
  shot: Shot;
  /** Which render the dialog starts. The card mounts it only while open. */
  step: ShotRenderStep;
  onClose: () => void;
  /** Set by a timeline whose shot has a linked Blockout clip. */
  blockout?: ShotRenderBlockout;
}

const EMPTY_IDS: readonly string[] = [];

const rememberedRef = (
  remembered: { provider?: string; model?: string } | undefined
): ShotModelRef | null =>
  remembered?.model && remembered.provider
    ? { id: remembered.model, provider: remembered.provider }
    : null;

/**
 * The ComfyUI workflow clip model's note and the action that opens an editable
 * copy of its graph in a workspace tab, then closes the dialog so the graph is
 * in view. Mounted only for that model, so the dialog itself does not need a
 * router.
 */
const ComfyWorkflowNote: React.FC<{
  modelId: string;
  onOpened: () => void;
}> = ({ modelId, onOpened }) => {
  const { t } = useTranslation();
  const { open, opening, error } = useOpenComfyWorkflow(modelId);
  const hasExample = comfyWorkflowExampleName(modelId) !== null;
  return (
    <FlexColumn gap={SPACING.xs}>
      <Caption color="secondary">
        {t("i18n-cont-storyboard-04.storyboard.shotRender.comfyWorkflow.note")}
      </Caption>
      {hasExample && (
        <EditorButton
          variant="outlined"
          disabled={opening}
          onClick={() => {
            void open().then((opened) => {
              if (opened) {
                onOpened();
              }
            });
          }}
        >
          {t(
            "i18n-cont-storyboard-04.storyboard.shotRender.comfyWorkflow.open"
          )}
        </EditorButton>
      )}
      {error && (
        <ErrorBanner
          report={{
            source: "operation-failure",
            summary: "Failed to open ComfyUI workflow",
            errorText: error
          }}
        >
          {error}
        </ErrorBanner>
      )}
    </FlexColumn>
  );
};

export const ShotRenderDialog: React.FC<ShotRenderDialogProps> = ({
  boardId,
  shot,
  step,
  onClose,
  blockout
}) => {
  const { t, i18n } = useTranslation();
  const { generateKeyframe, generateClip } = useGenerateShot();
  const { models: imageModels } = useImageModelsByProvider();
  const { models: videoModels } = useVideoModelsByProvider();
  const boardImageModel = useStoryboardStore(
    (state) => state.boards[boardId]?.imageModel ?? null
  );
  const boardVideoModel = useStoryboardStore(
    (state) => state.boards[boardId]?.videoModel ?? null
  );
  const imageDefault = useModelPreferencesStore(
    (state) => state.defaults["image_model"]
  );
  const boardEntityIds = useStoryboardStore(
    (state) => state.boards[boardId]?.entityIds ?? EMPTY_IDS
  );
  const hasEntities = boardEntityIds.length > 0;
  const { data: allEntities } = useEntities();
  // What the creator picked in this dialog; null falls back to the default.
  const [pickedStill, setPickedStill] = useState<ImageModelValue | null>(null);
  const [pickedClip, setPickedClip] = useState<VideoModelValue | null>(null);

  // Still & entity reference selection for clip renders, mirroring SceneClipDialog.
  const stillAssetId = shot.keyframe?.asset_id ?? undefined;
  const initialMode = shotRenderMode(shot);
  const [hasCustomInputs, setHasCustomInputs] = useState(false);
  const [useStill, setUseStill] = useState(
    () => initialMode === "keyframe" && Boolean(stillAssetId)
  );
  const [customEntityIds, setCustomEntityIds] = useState<string[] | null>(null);
  const [pickedEntities, setPickedEntities] = useState<Entity[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const addEntityRef = useRef<HTMLButtonElement | null>(null);

  const castEntities = useMemo(() => {
    const ids = new Set(boardEntityIdsWithShots([...boardEntityIds], [shot]));
    return (allEntities ?? []).filter((entity) => ids.has(entity.id));
  }, [allEntities, boardEntityIds, shot]);

  const entityTiles = useMemo(() => {
    const inCast = new Set(castEntities.map((entity) => entity.id));
    return [
      ...castEntities,
      ...pickedEntities.filter((entity) => !inCast.has(entity.id))
    ];
  }, [castEntities, pickedEntities]);

  const defaultEntityIds = useMemo(() => {
    if (initialMode !== "reference") {
      return [];
    }
    return entitiesForShot(shot, castEntities)
      .filter((entity) => Boolean(entity.reference_images?.[0]?.asset_id))
      .map((entity) => entity.id);
  }, [initialMode, shot, castEntities]);

  const selectedEntityIds = customEntityIds ?? defaultEntityIds;

  const selectedEntityAssets = useMemo(() => {
    const byId = new Map(entityTiles.map((entity) => [entity.id, entity]));
    const assets: Array<{ entityId: string; assetId: string }> = [];
    for (const id of selectedEntityIds) {
      const assetId = byId.get(id)?.reference_images?.[0]?.asset_id;
      if (assetId) {
        assets.push({ entityId: id, assetId });
      }
    }
    return assets;
  }, [entityTiles, selectedEntityIds]);

  const selectedReferenceAssets = useMemo(() => {
    const list: Array<{ kind: "still" | "entity"; id: string; assetId: string }> =
      [];
    if (useStill && stillAssetId) {
      list.push({ kind: "still", id: shot.id, assetId: stillAssetId });
    }
    for (const entry of selectedEntityAssets) {
      list.push({
        kind: "entity",
        id: entry.entityId,
        assetId: entry.assetId
      });
    }
    return list;
  }, [useStill, stillAssetId, shot.id, selectedEntityAssets]);

  const handleToggleStill = useCallback(() => {
    if (!stillAssetId) {
      return;
    }
    setHasCustomInputs(true);
    setUseStill((current) => !current);
  }, [stillAssetId]);

  const handleToggleEntity = useCallback(
    (entityId: string) => {
      setHasCustomInputs(true);
      setCustomEntityIds((current) => {
        const base = current ?? defaultEntityIds;
        return base.includes(entityId)
          ? base.filter((id) => id !== entityId)
          : [...base, entityId];
      });
    },
    [defaultEntityIds]
  );

  const handlePickEntity = useCallback(
    (entity: Entity) => {
      setPickedEntities((current) =>
        current.some((item) => item.id === entity.id)
          ? current
          : [...current, entity]
      );
      if (entity.reference_images?.[0]?.asset_id) {
        handleToggleEntity(entity.id);
      }
    },
    [handleToggleEntity]
  );

  // SAFETY: clipTaskForShot returns the task names that ClipModelTask enumerates.
  const clipTask: ClipModelTask = !hasCustomInputs
    ? (clipTaskForShot(shot) as ClipModelTask)
    : selectedEntityAssets.length > 0
      ? "reference_to_video"
      : useStill && stillAssetId
        ? "image_to_video"
        : "text_to_video";

  const inputOverride: ClipRenderInputOverride | undefined = useMemo(() => {
    if (!hasCustomInputs) {
      return undefined;
    }
    if (selectedEntityAssets.length > 0) {
      return {
        mode: "references",
        assetIds: selectedReferenceAssets.map((entry) => entry.assetId)
      };
    }
    if (useStill && stillAssetId) {
      return { mode: "still", stillAssetId };
    }
    return { mode: "none" };
  }, [
    hasCustomInputs,
    selectedEntityAssets.length,
    selectedReferenceAssets,
    useStill,
    stillAssetId
  ]);

  // A keyframe shot with no custom input selection still needs a still to animate.
  const needsStill = !hasCustomInputs && initialMode === "keyframe" && !shot.keyframe;
  const tooManyReferences =
    selectedEntityAssets.length > 0 &&
    selectedReferenceAssets.length > ONE_TAKE_MAX_IMAGES;

  const defaultStill = useMemo((): ImageModelValue | null => {
    const candidates = [
      shot.still_model,
      boardImageModel,
      rememberedRef(getRememberedModel("image")),
      // The saved image default, which connecting a provider sets: an
      // installed example board has no model of its own, and the dialog
      // opened empty on it.
      imageDefault
    ];
    for (const ref of candidates) {
      if (
        ref &&
        imageModels.some(
          (model) => model.id === ref.id && model.provider === ref.provider
        )
      ) {
        return imageValue(ref);
      }
    }
    return null;
  }, [shot.still_model, boardImageModel, imageModels, imageDefault]);

  const defaultClip = useMemo((): VideoModelValue | null => {
    const candidates = [
      shot.clip_model,
      boardVideoModel,
      rememberedRef(getRememberedModelForTask("video", clipTask)),
      rememberedRef(getRememberedModel("video"))
    ];
    for (const ref of candidates) {
      if (
        ref &&
        videoModels.some(
          (model) =>
            model.id === ref.id &&
            model.provider === ref.provider &&
            modelMatchesTask(model.supported_tasks, clipTask)
        )
      ) {
        return videoValue(ref);
      }
    }
    return null;
  }, [shot.clip_model, boardVideoModel, videoModels, clipTask]);

  const stillSelection = pickedStill ?? defaultStill;
  const pickedClipFitsTask = useMemo(() => {
    if (!pickedClip) {
      return false;
    }
    const model = videoModels.find(
      (candidate) =>
        candidate.id === pickedClip.id &&
        candidate.provider === pickedClip.provider
    );
    return model ? modelMatchesTask(model.supported_tasks, clipTask) : true;
  }, [pickedClip, videoModels, clipTask]);
  const clipSelection = (pickedClipFitsTask ? pickedClip : null) ?? defaultClip;
  const selection = step === "clip" ? clipSelection : stillSelection;

  // The resolutions the clip model declares, or the standard set when it
  // declares none. A pick the model cannot do falls back to its first one.
  const resolutionOptions = useMemo(() => {
    const declared = videoModels.find(
      (model) =>
        model.id === clipSelection?.id &&
        model.provider === clipSelection?.provider
    )?.resolutions;
    const allowed: readonly string[] =
      declared && declared.length > 0 ? declared : VIDEO_RESOLUTIONS;
    return allowed.map((value) => ({ value, label: value }));
  }, [videoModels, clipSelection?.id, clipSelection?.provider]);
  const rememberedResolution = useStoryboardRenderPrefsStore(
    (state) => state.clipResolution
  );
  const setClipResolution = useStoryboardRenderPrefsStore(
    (state) => state.setClipResolution
  );
  const [pickedResolution, setPickedResolution] =
    useState(rememberedResolution);
  const resolution = resolutionOptions.some(
    (option) => option.value === pickedResolution
  )
    ? pickedResolution
    : (resolutionOptions[0]?.value ?? CLIP_RESOLUTION);

  // Decided from the tasks the catalog reports for the model, never its name.
  const clipModel = useMemo(
    () =>
      videoModels.find(
        (model) =>
          model.id === clipSelection?.id &&
          model.provider === clipSelection?.provider
      ),
    [videoModels, clipSelection?.id, clipSelection?.provider]
  );
  const takesReferenceVideo = modelTakesReferenceVideo(
    clipModel?.supported_tasks
  );
  // A model that declares its output lengths makes nothing longer than the
  // longest one, so a longer reference is followed only up to there.
  const { data: clipMediaOptions } = useMediaOptions({
    provider: blockout ? clipSelection?.provider : null,
    model: blockout ? clipSelection?.id : null,
    task: "video"
  });
  const durations = clipMediaOptions?.durations;
  const longestTakeSec =
    durations && durations.length > 0 ? Math.max(...durations) : undefined;
  const blockoutTooLong =
    takesReferenceVideo &&
    blockout?.durationMs !== undefined &&
    longestTakeSec !== undefined &&
    blockout.durationMs > longestTakeSec * 1000;

  const shots = useMemo(() => [shot], [shot]);
  const modelForShot = useCallback(() => selection, [selection]);
  const estimate = useRenderBatchCostEstimate(
    boardId,
    shots,
    step,
    modelForShot,
    resolution
  );

  // A start that fails records its reason on the shot, which the card shows.
  const handleConfirm = useCallback(() => {
    if (!selection) {
      return;
    }
    if (step === "clip") {
      setClipResolution(resolution);
    }
    const clipOptions = {
      resolution,
      ...(inputOverride && { inputOverride })
    };
    const render =
      step !== "clip"
        ? generateKeyframe(boardId, shot, selection)
        : blockout
          ? // A failed reference render is reported on the Blockout rows.
            blockout
              .prepare(takesReferenceVideo)
              .then((source) =>
                generateClip(boardId, shot, selection, undefined, {
                  ...clipOptions,
                  blockout: source
                })
              )
          : generateClip(boardId, shot, selection, undefined, clipOptions);
    void render.catch(() => undefined);
    onClose();
  }, [
    selection,
    step,
    generateClip,
    generateKeyframe,
    boardId,
    shot,
    resolution,
    inputOverride,
    setClipResolution,
    onClose,
    blockout,
    takesReferenceVideo
  ]);

  const isClip = step === "clip";
  const comfyWorkflow = isClip && isComfyWorkflowModel(clipSelection);
  const priced = estimate.pricedRequestCount > 0 && estimate.cost > 0;
  const formattedCost = new Intl.NumberFormat(
    i18n.resolvedLanguage ?? i18n.language,
    { style: "currency", currency: "USD" }
  ).format(estimate.cost);
  const verb = isClip
    ? t("i18n-cont-storyboard-04.storyboard.shotRender.renderClip")
    : t("i18n-cont-storyboard-04.storyboard.shotRender.renderStill");

  return (
    <Dialog
      open
      onClose={onClose}
      title={verb}
      onConfirm={handleConfirm}
      confirmText={
        priced
          ? t("i18n-cont-storyboard-04.storyboard.shotRender.confirmWithCost", {
              verb,
              cost: formattedCost
            })
          : verb
      }
      confirmDisabled={!selection || (isClip && (needsStill || tooManyReferences))}
    >
      <FlexColumn gap={SPACING.lg}>
        <Caption color="secondary">
          {isClip
            ? t("i18n-cont-storyboard-04.storyboard.shotRender.clipDescription")
            : t("i18n-cont-storyboard-04.storyboard.shotRender.stillDescription")}
        </Caption>
        {isClip ? (
          <>
            <FormSection
              label={t("screens4_14.storyboard.sceneClip.references")}
            >
              <Caption color="secondary">
                {t("i18n-cont-storyboard-04.storyboard.shotRender.referencesHelp", {
                  defaultValue:
                    "Choose the shot still or entity references to guide this clip. Turning all off renders from the prompt alone."
                })}
              </Caption>
              <FormField label={t("screens4_14.storyboard.sceneClip.stills")}>
                <FlexRow gap={SPACING.sm} wrap data-testid="shot-render-stills">
                  <SceneClipReferenceTile
                    assetId={stillAssetId}
                    alt={
                      shot.slug ??
                      t("screens4_14.storyboard.sceneClip.shotStillAlt")
                    }
                    selected={useStill && Boolean(stillAssetId)}
                    unavailableText={
                      stillAssetId
                        ? undefined
                        : t("screens4_14.storyboard.sceneClip.noStill")
                    }
                    imageLabel={
                      useStill && stillAssetId
                        ? selectedEntityAssets.length > 0
                          ? t(
                              "screens4_14.storyboard.sceneClip.imageReference",
                              {
                                number: new Intl.NumberFormat(
                                  i18n.language
                                ).format(1)
                              }
                            ).trim()
                          : t("screens4_17.storyboard.shotHoverToolbar.media.still", {
                              defaultValue: "Still"
                            })
                        : undefined
                    }
                    detail={
                      shot.slug ??
                      t("screens4_15.storyboard.shotCard.shotNumber", {
                        number: new Intl.NumberFormat(i18n.language).format(
                          shot.index + 1
                        )
                      })
                    }
                    onToggle={handleToggleStill}
                    testId="shot-render-still"
                  />
                </FlexRow>
              </FormField>
              <FormField label={t("screens4_14.storyboard.sceneClip.entities")}>
                <FlexColumn gap={SPACING.sm}>
                  {entityTiles.length > 0 && (
                    <FlexRow
                      gap={SPACING.sm}
                      wrap
                      data-testid="shot-render-entities"
                    >
                      {entityTiles.map((entity) => {
                        const assetId = entity.reference_images?.[0]?.asset_id;
                        const refIndex = selectedReferenceAssets.findIndex(
                          (entry) =>
                            entry.kind === "entity" && entry.id === entity.id
                        );
                        return (
                          <SceneClipReferenceTile
                            key={entity.id}
                            assetId={assetId ?? undefined}
                            alt={entity.name}
                            selected={refIndex >= 0}
                            unavailableText={
                              assetId
                                ? undefined
                                : t(
                                    "screens4_14.storyboard.sceneClip.noEntityImage"
                                  )
                            }
                            imageLabel={
                              refIndex >= 0
                                ? t(
                                    "screens4_14.storyboard.sceneClip.imageReference",
                                    {
                                      number: new Intl.NumberFormat(
                                        i18n.language
                                      ).format(refIndex + 1)
                                    }
                                  ).trim()
                                : undefined
                            }
                            detail={entity.name}
                            onToggle={() => handleToggleEntity(entity.id)}
                            testId={`shot-render-entity-${entity.id}`}
                          />
                        );
                      })}
                    </FlexRow>
                  )}
                  <Box>
                    <EditorButton
                      ref={addEntityRef}
                      variant="outlined"
                      startIcon={<AddIcon />}
                      onClick={() => setPickerOpen(true)}
                      aria-haspopup="dialog"
                      aria-expanded={pickerOpen}
                    >
                      {t("screens4_14.storyboard.sceneClip.addEntity")}
                    </EditorButton>
                  </Box>
                  {pickerOpen && (
                    <Popover
                      open
                      anchorEl={addEntityRef.current}
                      onClose={() => setPickerOpen(false)}
                      placement="bottom-left"
                      maxWidth="28rem"
                    >
                      <Box
                        sx={{
                          p: SPACING.md,
                          width: "28rem",
                          maxWidth: "100%"
                        }}
                      >
                        <EntityPicker
                          onSelect={handlePickEntity}
                          selectedIds={selectedEntityIds}
                          height="20rem"
                          autoFocus
                        />
                      </Box>
                    </Popover>
                  )}
                </FlexColumn>
              </FormField>
              {tooManyReferences && (
                <ErrorBanner
                  report={{
                    source: "operation-failure",
                    summary: "Too many reference images selected"
                  }}
                >
                  {t("screens4_14.storyboard.sceneClip.blockers.imageLimit", {
                    imageCount: new Intl.NumberFormat(i18n.language).format(
                      selectedReferenceAssets.length
                    ),
                    limit: new Intl.NumberFormat(i18n.language).format(
                      ONE_TAKE_MAX_IMAGES
                    ),
                    remove: new Intl.NumberFormat(i18n.language).format(
                      selectedReferenceAssets.length - ONE_TAKE_MAX_IMAGES
                    )
                  })}
                </ErrorBanner>
              )}
            </FormSection>
            <FormField
              label={t(
                `i18n-cont-storyboard-04.storyboard.shotRender.clipTask.${clipTask}`
              )}
              sx={modelFieldSx}
            >
              <VideoModelSelect
                value={clipSelection?.id ?? ""}
                provider={clipSelection?.provider}
                task={clipTask}
                onChange={setPickedClip}
              />
            </FormField>
            {comfyWorkflow && clipSelection?.id && (
              <ComfyWorkflowNote
                modelId={clipSelection.id}
                onOpened={onClose}
              />
            )}
            {blockout && clipSelection && (
              <AlertBanner
                severity={takesReferenceVideo ? "info" : "warning"}
                data-testid="shot-render-blockout-note"
              >
                {takesReferenceVideo
                  ? t("blockout3d.render.withReference")
                  : t("blockout3d.render.promptOnly", {
                      move: blockout.cameraMove
                    })}
              </AlertBanner>
            )}
            {blockout?.durationMs !== undefined && blockoutTooLong && (
              <AlertBanner
                severity="warning"
                data-testid="shot-render-blockout-too-long"
              >
                {t("blockout3d.render.tooLong", {
                  blockout: (blockout.durationMs / 1000).toFixed(1),
                  max: longestTakeSec
                })}
              </AlertBanner>
            )}
            <SelectField
              label={t("i18n-cont-storyboard-04.storyboard.shotRender.resolution")}
              value={resolution}
              onChange={setPickedResolution}
              options={resolutionOptions}
            />
          </>
        ) : (
          <FormField
            label={t("i18n-cont-storyboard-04.storyboard.shotRender.stillModel")}
            sx={modelFieldSx}
          >
            <ImageModelSelect
              value={stillSelection?.id ?? ""}
              provider={stillSelection?.provider}
              task={STILL_MODEL_TASKS}
              onChange={setPickedStill}
            />
            {hasEntities && (
              <EntityStillModelWarning
                modelId={stillSelection?.id}
                provider={stillSelection?.provider}
              />
            )}
          </FormField>
        )}
        {isClip && needsStill ? (
          <ErrorBanner
            report={{
              source: "operation-failure",
              summary: "Still image required before rendering clip"
            }}
          >
            {t("i18n-cont-storyboard-04.storyboard.shotRender.stillRequired")}
          </ErrorBanner>
        ) : (
          <RenderCostSummary estimate={estimate} />
        )}
      </FlexColumn>
    </Dialog>
  );
};

export default ShotRenderDialog;
