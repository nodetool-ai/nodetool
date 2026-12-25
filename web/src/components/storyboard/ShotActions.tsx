/**
 * ShotActions
 *
 * Everything a creator can do to one shot from its media: edit, regenerate the
 * still, render a clip, upload a still, and the "Shot actions" menu (render,
 * continue from the previous shot's last frame, download, send to workflow,
 * duplicate, delete), together with the render and delete dialogs those open.
 *
 * Two places show it. The shot card puts it on its media as the hover row
 * ({@link ShotHoverToolbar}). The fullscreen gallery ({@link ShotMediaViewer})
 * puts it in its own toolbar for the shot on screen, so stepping through the
 * board in the viewer keeps the same actions the card has.
 */

import React, { memo, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMediaQuery } from "@mui/material";
import { useShallow } from "zustand/react/shallow";
import type { Shot, VideoRef } from "@nodetool-ai/protocol";
import {
  resolveEffectiveProductionRequirement,
  shotRenderMode
} from "@nodetool-ai/protocol";
import DashboardOutlinedIcon from "@mui/icons-material/DashboardOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import ImageOutlinedIcon from "@mui/icons-material/ImageOutlined";
import MovieOutlinedIcon from "@mui/icons-material/MovieOutlined";
import StopOutlinedIcon from "@mui/icons-material/StopOutlined";

import {
  Box,
  Dialog,
  Text,
  ToolbarIconButton
} from "../ui_primitives";
import { useOpenRenderAsWorkflow } from "./OpenRenderAsWorkflow";
import ShotHoverToolbar from "./ShotHoverToolbar";
import ShotRenderDialog, { type ShotRenderStep } from "./ShotRenderDialog";
import { isShotGenerating } from "./ShotStatusPill";
import { downloadResolvedMedia, shotDownloadName } from "./shotMediaDownload";
import { shotWorkflowMedia } from "./shotWorkflowMedia";
import { useStoryboardStore } from "../../stores/storyboard/StoryboardStore";
import {
  cancelShotGeneration,
  coveringOneTakeJob,
  useStoryboardGenerationStore
} from "../../stores/storyboard/StoryboardGenerationStore";
import { sceneOrder } from "../../lib/storyboard/sceneOrder";
import { useBoardImageModel } from "../../hooks/storyboard/useShotCostEstimate";
import { priceRenderStep } from "../../hooks/storyboard/shotCostPricing";
import { STILL_RESOLUTION } from "../../hooks/storyboard/renderSpec";
import {
  useResolvedMedia,
  useResolvedMediaUri
} from "../../hooks/useResolvedMediaUri";
import { useAssetUpload } from "../../serverState/useAssetUpload";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { openStoryboardOnCanvas } from "../creative_canvas/openStoryboardCanvas";
import { getErrorMessage } from "../../utils/errorHandling";
import { mediaRefFromAsset } from "../../utils/mediaRef";
import { captureLastFrame } from "./lastFrame";

/**
 * The clip a shot's card previews: the accepted clip, else the latest take, so
 * a rendered take can be seen before the creator accepts it. A shot that is a
 * still with motion graphics has none. A shot covered by another shot's clip
 * has no latest-take fallback: its takes are the ones a one take or scene
 * clip replaced, and the board preview plays its window instead.
 */
export const shotPreviewClip = (shot: Shot): VideoRef | undefined =>
  resolveEffectiveProductionRequirement(undefined, shot.production)
    ?.media_strategy === "still_motion_graphics"
    ? undefined
    : (shot.clip ?? (shot.covered_by ? undefined : shot.clip_versions?.at(-1)));

interface ShotActionsProps {
  boardId: string;
  shot: Shot;
  /** Hides every action that changes the board. */
  readOnly?: boolean;
  /**
   * `hover` is the card's row, shown under the pointer. `inline` sits in a
   * toolbar that is always visible, such as the fullscreen viewer's, which has
   * its own download for the item on screen.
   * @default "hover"
   */
  placement?: "hover" | "inline";
  /** Plays the storyboard slideshow starting from this shot. */
  onPlay?: () => void;
  /** The shot is part of a scene clip, so its own render says so. */
  renderAlone?: boolean;
  /** Opens the shot's editor. Without it there is no edit action. */
  onEdit?: (shotId: string, focus: "fields" | "dialogue") => void;
  /** Called after the shot is deleted, for a surface that showed it. */
  onDeleted?: () => void;
}

/**
 * The dialogs sit wherever the actions do — inside a card, or inside the
 * viewer — so their clicks would bubble into that surface's handlers (select
 * the card, open the viewer) through the React tree.
 */
const swallowEvent = (event: React.SyntheticEvent): void => {
  event.stopPropagation();
};

const hiddenInputSx = { display: "none" } as const;

const ShotActionsInner: React.FC<ShotActionsProps> = ({
  renderAlone,
  boardId,
  shot,
  readOnly,
  placement = "hover",
  onPlay,
  onEdit,
  onDeleted
}) => {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const isCoarsePointer = useMediaQuery("(pointer: coarse)");
  const openRenderAsWorkflow = useOpenRenderAsWorkflow();
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const formatCost = (value: number): string =>
    new Intl.NumberFormat(locale, {
      style: "currency",
      currency: "USD",
      maximumSignificantDigits: 8
    }).format(value);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [renderStep, setRenderStep] = useState<ShotRenderStep | null>(null);

  // The generate/regenerate tooltip says what a still costs before its dialog opens:
  // the same per-step price the shot editor's cost estimate uses.
  const boardImageModel = useBoardImageModel(boardId);
  const stillCost = useMemo(
    () =>
      priceRenderStep(
        "Still",
        shot.still_model ?? boardImageModel,
        "still model",
        STILL_RESOLUTION,
        undefined,
        []
      ).cost,
    [shot.still_model, boardImageModel]
  );
  const duplicateShot = useStoryboardStore((state) => state.duplicateShot);
  const nudgeShot = useStoryboardStore((state) => state.nudgeShot);
  // Where the shot sits in its scene, for the menu's move items.
  const placeInScene = useStoryboardStore(
    useShallow((state) => {
      const shots = state.boards[boardId]?.shots ?? [];
      const group = sceneOrder(shots).find((g) =>
        g.shots.some((s) => s.id === shot.id)
      );
      const at = group ? group.shots.findIndex((s) => s.id === shot.id) : -1;
      return {
        first: at <= 0,
        last: !group || at === group.shots.length - 1
      };
    })
  );
  const removeShot = useStoryboardStore((state) => state.removeShot);
  const setShotKeyframe = useStoryboardStore((state) => state.setShotKeyframe);
  const setShotStatus = useStoryboardStore((state) => state.setShotStatus);
  // The clip the previous shot ends on, for continuing this shot from its
  // last frame. Null while that shot has no clip; unused on the first shot.
  const previousClip = useStoryboardStore(
    useCallback(
      (state) =>
        state.boards[boardId]?.shots.find((s) => s.index === shot.index - 1)
          ?.clip ?? null,
      [boardId, shot.index]
    )
  );
  const previousClipUri = useResolvedMediaUri(previousClip);
  const appendShotKeyframeVersion = useStoryboardStore(
    (state) => state.appendShotKeyframeVersion
  );
  const uploadAsset = useAssetUpload((state) => state.uploadAsset);

  const coveringJob = useStoryboardGenerationStore((state) =>
    coveringOneTakeJob(state.shotJobs, shot.id)
  );
  const isGenerating = isShotGenerating(shot) || coveringJob !== undefined;
  const renderMode = shotRenderMode(shot);
  // A keyframe shot animates its still, so its clip waits for one.
  const clipNeedsStill = renderMode === "keyframe" && !shot.keyframe;
  // Contextual primary render action on the hover bar: Generate still until a
  // still exists (unless direct-to-video), then Render clip.
  const primaryActionIsStill = !shot.keyframe && renderMode !== "direct";
  // Download needs a URL, not a locator: the clip once there is one, the
  // selected still before that.
  const clipUri = useResolvedMediaUri(shotPreviewClip(shot));
  const keyframeUri = useResolvedMedia(shot.keyframe).url;
  const downloadUri = clipUri ?? keyframeUri;
  const downloadKind = clipUri ? "clip" : "still";
  const workflowMedia = useMemo(() => shotWorkflowMedia(shot), [shot]);
  const generationRecord = (shot.clip ?? shot.keyframe)?.render_inputs;
  const hasGenerationRecord = Boolean(generationRecord?.generation);
  const shotName = t("screens4_15.storyboard.shotCard.shotName", {
    number: new Intl.NumberFormat(locale).format(shot.index + 1),
    title: shot.slug ?? t("screens4_15.storyboard.shotCard.untitledShot")
  });

  const handleOpenDeleteConfirm = useCallback(() => setConfirmDelete(true), []);
  const handleCloseDeleteConfirm = useCallback(
    () => setConfirmDelete(false),
    []
  );
  const handleRenderStill = useCallback(() => setRenderStep("still"), []);
  const handleRenderClip = useCallback(() => setRenderStep("clip"), []);
  const handleCloseRender = useCallback(() => setRenderStep(null), []);
  const handleStopGeneration = useCallback(() => {
    cancelShotGeneration(boardId, shot.id);
  }, [boardId, shot.id]);

  const handleOpenAsWorkflow = useCallback(() => {
    if (generationRecord?.generation) {
      void openRenderAsWorkflow(generationRecord);
    }
  }, [generationRecord, openRenderAsWorkflow]);

  const handleDownload = useCallback(() => {
    if (!downloadUri) {
      return;
    }
    void downloadResolvedMedia(
      downloadUri,
      shotDownloadName(shot.index, downloadKind, downloadUri)
    );
  }, [downloadUri, downloadKind, shot.index]);

  const handleDuplicate = useCallback(() => {
    duplicateShot(boardId, shot.id);
  }, [duplicateShot, boardId, shot.id]);

  const handleDeleteConfirmed = useCallback(() => {
    setConfirmDelete(false);
    removeShot(boardId, shot.id);
    onDeleted?.();
  }, [removeShot, boardId, shot.id, onDeleted]);

  const handleEdit = useCallback(
    () => onEdit?.(shot.id, "fields"),
    [onEdit, shot.id]
  );

  const handleExploreOnCanvas = useCallback(() => {
    const board = useStoryboardStore.getState().getBoard(boardId);
    const activeTab = useWorkspaceTabsStore.getState().getActiveTab();
    const projectId =
      activeTab?.type === "storyboard" && activeTab.ref === boardId
        ? activeTab.projectId
        : activeTab?.projectId;
    const shotLabel = shot.slug?.trim() || `Shot ${shot.index + 1}`;
    const title = board?.title?.trim()
      ? `${board.title.trim()} · ${shotLabel}`
      : `${shotLabel} Canvas`;
    void openStoryboardOnCanvas({
      storyboardId: boardId,
      sceneId: shot.scene_id,
      shotId: shot.id,
      title,
      projectId
    }).catch((error: unknown) => {
      useNotificationStore.getState().addNotification({
        type: "error",
        alert: true,
        dismissable: true,
        content: getErrorMessage(error, "Could not open shot on canvas")
      });
    });
  }, [boardId, shot.id, shot.index, shot.scene_id, shot.slug]);

  const handleUpload = useCallback(
    (files: File[]) => {
      const file = files[0];
      if (!file) {
        return;
      }
      uploadAsset({
        file,
        onCompleted: (asset) => {
          const still = mediaRefFromAsset(asset, "image");
          const current = useStoryboardStore
            .getState()
            .getBoard(boardId)
            ?.shots.find((candidate) => candidate.id === shot.id);
          if (!current || current.keyframe) {
            appendShotKeyframeVersion(boardId, shot.id, still);
            return;
          }
          setShotKeyframe(boardId, shot.id, still);
          if (
            !current.clip &&
            (current.status === "planned" || current.status === "failed")
          ) {
            setShotStatus(boardId, shot.id, "keyframe_ready");
          }
        },
        onFailed: (error) =>
          useNotificationStore.getState().addNotification({
            type: "error",
            alert: true,
            dismissable: true,
            content: t("screens4_15.storyboard.shotCard.uploadFailed", {
              error
            })
          })
      });
    },
    [
      uploadAsset,
      appendShotKeyframeVersion,
      setShotKeyframe,
      setShotStatus,
      boardId,
      shot.id,
      t
    ]
  );

  const handleTriggerUpload = useCallback(() => {
    uploadInputRef.current?.click();
  }, []);

  const handleUploadInputChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files ?? []);
      event.target.value = "";
      if (files.length > 0) {
        handleUpload(files);
      }
    },
    [handleUpload]
  );

  // The previous shot's last frame becomes this shot's current still, so the
  // two clips cut on the same picture. Earlier stills stay as takes.
  const handleUseLastFrame = useCallback(() => {
    if (!previousClipUri) {
      return;
    }
    const reportFailure = (error: unknown): void =>
      useNotificationStore.getState().addNotification({
        type: "error",
        alert: true,
        dismissable: true,
        content: t("screens4_15.storyboard.shotCard.lastFrameFailed", {
          number: new Intl.NumberFormat(locale).format(shot.index + 1),
          error: error instanceof Error ? error.message : String(error)
        })
      });
    captureLastFrame(previousClipUri, `shot-${shot.index}-last-frame.png`)
      .then((file) =>
        uploadAsset({
          file,
          onCompleted: (asset) => {
            setShotKeyframe(
              boardId,
              shot.id,
              mediaRefFromAsset(asset, "image")
            );
            if (!shot.clip) {
              setShotStatus(boardId, shot.id, "keyframe_ready");
            }
          },
          onFailed: reportFailure
        })
      )
      .catch(reportFailure);
  }, [
    previousClipUri,
    t,
    locale,
    shot.index,
    shot.id,
    shot.clip,
    uploadAsset,
    setShotKeyframe,
    setShotStatus,
    boardId
  ]);

  // Avoid duplicating the contextual inline render action in ⋮ on fine pointers.
  // On coarse pointers inline icons are hidden, so ⋮ holds edit + both render actions.
  const hideInlineOnCoarse = placement === "hover" && isCoarsePointer;
  const showMenuRenderStill =
    !readOnly &&
    renderMode !== "direct" &&
    (!primaryActionIsStill || hideInlineOnCoarse);
  const showMenuRenderClip =
    !readOnly && (primaryActionIsStill || hideInlineOnCoarse);

  const stillTooltip = primaryActionIsStill
    ? stillCost
      ? t("screens4_15.storyboard.shotCard.generateStillPricedTooltip", {
          cost: formatCost(stillCost),
          defaultValue: "Generate a still and pick its model · about {{cost}}"
        })
      : t("screens4_15.storyboard.shotCard.generateStillTooltip", {
          defaultValue: "Generate a still and pick its model"
        })
    : stillCost
      ? t("screens4_15.storyboard.shotCard.regenerateStillPricedTooltip", {
          cost: formatCost(stillCost)
        })
      : t("screens4_15.storyboard.shotCard.regenerateStillTooltip");

  return (
    <>
      {!readOnly && (
        <Box
          component="input"
          ref={uploadInputRef}
          type="file"
          accept="image/*"
          aria-label={t("screens4_15.storyboard.shotCard.uploadStill")}
          onChange={handleUploadInputChange}
          onClick={swallowEvent}
          sx={hiddenInputSx}
        />
      )}
      <ShotHoverToolbar
        inline={placement === "inline"}
        onEditMenu={
          !readOnly && onEdit && hideInlineOnCoarse ? handleEdit : undefined
        }
        onPlay={placement === "hover" ? onPlay : undefined}
        onRenderStill={showMenuRenderStill ? handleRenderStill : undefined}
        renderStillLabel={
          primaryActionIsStill
            ? t("screens4_15.storyboard.shotCard.generateStill", {
                defaultValue: "Generate still"
              })
            : undefined
        }
        onRenderClip={showMenuRenderClip ? handleRenderClip : undefined}
        renderClipLabel={
          renderAlone ? t("sceneClipBracket.renderAlone") : undefined
        }
        renderClipDisabled={clipNeedsStill}
        renderDisabled={isGenerating}
        onStopGeneration={!readOnly && isGenerating ? handleStopGeneration : undefined}
        pinned={!readOnly && isGenerating}
        onUploadStill={readOnly ? undefined : handleTriggerUpload}
        onOpenAsWorkflow={
          hasGenerationRecord ? handleOpenAsWorkflow : undefined
        }
        onDownload={
          downloadUri && placement === "hover" ? handleDownload : undefined
        }
        downloadLabel={downloadKind}
        sendToWorkflowItems={workflowMedia}
        useLastFrame={
          readOnly || shot.index === 0
            ? undefined
            : {
                label: t("screens4_15.storyboard.shotCard.useLastFrame", {
                  number: new Intl.NumberFormat(locale).format(shot.index)
                }),
                disabled: isGenerating || !previousClipUri,
                onSelect: handleUseLastFrame
              }
        }
        onDuplicate={readOnly ? undefined : handleDuplicate}
        move={
          readOnly || (placeInScene.first && placeInScene.last)
            ? undefined
            : {
                earlierDisabled: placeInScene.first,
                laterDisabled: placeInScene.last,
                onEarlier: () => nudgeShot(boardId, shot.id, "up"),
                onLater: () => nudgeShot(boardId, shot.id, "down")
              }
        }
        onDelete={readOnly ? undefined : handleOpenDeleteConfirm}
      >
        {!readOnly && (
          <>
            {isGenerating ? (
              <ToolbarIconButton
                icon={<StopOutlinedIcon fontSize="inherit" />}
                variant="error"
                tooltip={t("screens4_15.storyboard.shotCard.stopGeneration", {
                  defaultValue: "Stop generation"
                })}
                ariaLabel={t("screens4_15.storyboard.shotCard.stopGeneration", {
                  defaultValue: "Stop generation"
                })}
                onClick={handleStopGeneration}
              />
            ) : primaryActionIsStill ? (
              <ToolbarIconButton
                icon={<ImageOutlinedIcon fontSize="inherit" />}
                tooltip={stillTooltip}
                ariaLabel={t("screens4_15.storyboard.shotCard.generateStill", {
                  defaultValue: "Generate still"
                })}
                onClick={handleRenderStill}
                disabled={isGenerating}
              />
            ) : (
              <ToolbarIconButton
                icon={<MovieOutlinedIcon fontSize="inherit" />}
                tooltip={
                  clipNeedsStill
                    ? t("screens4_15.storyboard.shotCard.renderStillFirst")
                    : t("screens4_15.storyboard.shotCard.renderClipTooltip")
                }
                ariaLabel={t("screens4_15.storyboard.shotCard.renderClip")}
                onClick={handleRenderClip}
                disabled={isGenerating || clipNeedsStill}
              />
            )}
            {onEdit && (
              <ToolbarIconButton
                icon={<EditOutlinedIcon fontSize="inherit" />}
                tooltip={t("screens4_15.storyboard.shotCard.editShot")}
                ariaLabel={t("screens4_15.storyboard.shotCard.editShot")}
                onClick={handleEdit}
              />
            )}
            <ToolbarIconButton
              icon={<DashboardOutlinedIcon fontSize="inherit" />}
              tooltip={t("screens4_15.storyboard.shotCard.exploreOnCanvas", {
                defaultValue: "Explore on canvas"
              })}
              ariaLabel={t("screens4_15.storyboard.shotCard.exploreOnCanvas", {
                defaultValue: "Explore on canvas"
              })}
              onClick={handleExploreOnCanvas}
            />
          </>
        )}
      </ShotHoverToolbar>

      <Box
        onClick={swallowEvent}
        onDoubleClick={swallowEvent}
        onKeyDown={swallowEvent}
        sx={{ display: "contents" }}
      >
        {/* Mounted only while open: it subscribes to both model catalogs. */}
        {renderStep && (
          <ShotRenderDialog
            boardId={boardId}
            shot={shot}
            step={renderStep}
            onClose={handleCloseRender}
          />
        )}

        <Dialog
          open={confirmDelete}
          onClose={handleCloseDeleteConfirm}
          title={t("screens4_15.storyboard.shotCard.deleteTitle")}
          onConfirm={handleDeleteConfirmed}
          confirmText={t("screens4_15.storyboard.shotCard.delete")}
          destructive
        >
          <Text>
            {t("screens4_15.storyboard.shotCard.deleteDescription", {
              shot: shotName
            })}
          </Text>
        </Dialog>
      </Box>
    </>
  );
};

export const ShotActions = memo(ShotActionsInner);
ShotActions.displayName = "ShotActions";

export default ShotActions;
