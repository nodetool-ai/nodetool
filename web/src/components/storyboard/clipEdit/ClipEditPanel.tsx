/**
 * The steps of one range edit: the comment, the fix of the paused frame, the
 * video edit of the range, and the decision on its result. Every paid step
 * shows what it is estimated to cost.
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import {
  CLIP_EDIT_STOPPED,
  clipEditAwaitsFit,
  clipEditPrompt,
  clipEditSlice,
  minClipSeconds,
  type ClipEdit,
  type ShotModelRef
} from "@nodetool-ai/protocol";

import {
  AlertBanner,
  Caption,
  EditorButton,
  FlexColumn,
  FlexRow,
  LabeledSwitch,
  LoadingSpinner,
  ResponsiveImage,
  Text,
  TextArea,
  ToggleGroup,
  ToggleOption,
  BORDER_RADIUS,
  SPACING
} from "../../ui_primitives";
import ImageModelSelect from "../../properties/ImageModelSelect";
import VideoModelSelect from "../../properties/VideoModelSelect";
import { priceRenderStep } from "../../../hooks/storyboard/shotCostPricing";
import {
  CLIP_RESOLUTION,
  STILL_RESOLUTION
} from "../../../hooks/storyboard/renderSpec";
import { modelFieldSx } from "../shotRenderModels";
import { useInStudio } from "../../../studio/StudioContext";
import type { ClipEditModels } from "./useClipEditModels";
import { formatSeconds } from "./clipEditView";

export type CompareSide = "before" | "after";

export interface ClipEditPanelProps {
  edit: ClipEdit | null;
  /** The comment of the selected edit, or of the one about to be made. */
  onComment: (comment: string) => void;
  onCommentFocus: () => void;
  clipSeconds: number;
  models: ClipEditModels;
  /** The frame capture and instruction are running before a paid step. */
  preparing: boolean;
  fixingFrame: boolean;
  proposal: string | null;
  frameError: string | null;
  compare: CompareSide | null;
  onCompare: (side: CompareSide | null) => void;
  onFixFrame: () => void;
  onUseFrame: () => void;
  onSkipFrame: () => void;
  onSendFrame: (send: boolean) => void;
  onRun: () => void;
  /** Fit a paid answer that could not be fitted before. */
  onFinish: () => void;
  onStop: () => void;
  /** The result was made without a kept edit, or with a removed one. */
  conflict: { covers: string[]; removed: string[] } | null;
  onKeep: () => void;
  onDiscard: () => void;
}

/** The approved frame shown beside its label. */
const THUMB_WIDTH = "6rem";

const asRef = (value: {
  id?: string;
  provider?: string;
  name?: string;
}): ShotModelRef => ({
  id: value.id ?? "",
  provider: value.provider as ShotModelRef["provider"],
  ...(value.name && { name: value.name })
});

const ClipEditPanelInner: React.FC<ClipEditPanelProps> = ({
  edit,
  onComment,
  onCommentFocus,
  clipSeconds,
  models,
  preparing,
  fixingFrame,
  proposal,
  frameError,
  compare,
  onCompare,
  onFixFrame,
  onUseFrame,
  onSkipFrame,
  onSendFrame,
  onRun,
  onFinish,
  onStop,
  conflict,
  onKeep,
  onDiscard
}) => {
  const { t, i18n } = useTranslation();
  const { videoModel, imageModel } = models;
  const inStudio = useInStudio();
  const status = edit?.status ?? "open";
  const editable = status === "open" || status === "failed";
  const hasWords = Boolean(edit && clipEditPrompt(edit));
  const awaitsFit = Boolean(edit && clipEditAwaitsFit(edit));
  const failure =
    edit?.failure_reason === CLIP_EDIT_STOPPED
      ? t("storyboardClipEdit.stopped")
      : edit?.failure_reason;
  const takesFrame =
    videoModel?.supported_tasks?.includes("video_to_video_reference") === true;
  const sendFrame = takesFrame && (edit?.send_frame ?? true);

  const minimum = minClipSeconds(videoModel?.durations);
  const rangeSeconds = edit ? edit.end_seconds - edit.start_seconds : 0;
  const slice = edit ? clipEditSlice(edit, clipSeconds, minimum) : null;
  const sliceSeconds = slice ? slice.endSeconds - slice.startSeconds : 0;

  const money = (
    label: string,
    model: ShotModelRef | null,
    resolution: string,
    seconds: number | undefined
  ): string => {
    const cost = priceRenderStep(
      label,
      model,
      label,
      resolution,
      seconds,
      []
    ).cost;
    return cost === null
      ? t("storyboardClipEdit.costUnknown")
      : t("storyboardClipEdit.cost", {
          cost: new Intl.NumberFormat(i18n.language, {
            style: "currency",
            currency: "USD",
            maximumFractionDigits: 3
          }).format(cost)
        });
  };

  const seconds = (value: number): string =>
    formatSeconds(value, i18n.language);

  return (
    <FlexColumn gap={SPACING.lg}>
      <TextArea
        assist={false}
        minRows={2}
        label={t("storyboardClipEdit.comment")}
        placeholder={t("storyboardClipEdit.commentPlaceholder")}
        value={edit?.comment ?? ""}
        disabled={!editable && status !== "ready"}
        onChange={onComment}
        onFocus={onCommentFocus}
      />
      {edit?.instruction && (
        <FlexColumn gap={SPACING.micro}>
          <Caption color="secondary">
            {t("storyboardClipEdit.instruction")}
          </Caption>
          <Text size="small" data-testid="clip-edit-instruction">
            {edit.instruction}
          </Text>
        </FlexColumn>
      )}

      {edit && status === "failed" && failure && (
        <AlertBanner severity="error">{failure}</AlertBanner>
      )}
      {edit && status === "ready" && failure && (
        <AlertBanner severity="warning">
          {t("storyboardClipEdit.retryFailed", { reason: failure })}
        </AlertBanner>
      )}
      {conflict && (
        <AlertBanner severity="warning">
          {t(
            `storyboardClipEdit.${
              status === "kept"
                ? conflict.covers.length > 0
                  ? "overlapKeptCovers"
                  : "overlapKeptRemoved"
                : conflict.covers.length > 0
                  ? "overlapCovers"
                  : "overlapRemoved"
            }`
          )}
        </AlertBanner>
      )}
      {awaitsFit && (
        <Caption color="secondary">
          {t("storyboardClipEdit.finishNote")}
        </Caption>
      )}

      {edit && editable && (
        <>
          <FlexColumn gap={SPACING.sm}>
            <Caption color="secondary">
              {t("storyboardClipEdit.frameStep")}
            </Caption>
            <FlexRow gap={SPACING.sm} align="center" wrap sx={modelFieldSx}>
              <ImageModelSelect
                task="image_edit"
                value={imageModel?.id ?? ""}
                onChange={(value) => models.pickImageModel(asRef(value))}
              />
              {!proposal && (
                <EditorButton
                  variant="outlined"
                  onClick={onFixFrame}
                  disabled={!imageModel || !hasWords || fixingFrame}
                  loading={fixingFrame}
                >
                  {t("storyboardClipEdit.fixFrame")}
                </EditorButton>
              )}
            </FlexRow>
            <Caption color="secondary" data-testid="clip-frame-cost">
              {money("Still", imageModel, STILL_RESOLUTION, undefined)}
            </Caption>
            {videoModel && !takesFrame && (
              <Caption color="secondary">
                {t("storyboardClipEdit.frameCheckOnly")}
              </Caption>
            )}
            {frameError && (
              <AlertBanner severity="error">{frameError}</AlertBanner>
            )}
            {proposal && (
              <FlexRow gap={SPACING.sm} wrap>
                <EditorButton variant="contained" onClick={onUseFrame}>
                  {t("storyboardClipEdit.useFrame")}
                </EditorButton>
                <EditorButton
                  variant="outlined"
                  onClick={onFixFrame}
                  disabled={!imageModel || fixingFrame}
                  loading={fixingFrame}
                >
                  {t("storyboardClipEdit.tryAgain")}
                </EditorButton>
                <EditorButton variant="text" onClick={onSkipFrame}>
                  {t("storyboardClipEdit.skipFrame")}
                </EditorButton>
              </FlexRow>
            )}
            {!proposal && edit.frame_asset_id && (
              <FlexRow gap={SPACING.sm} align="center">
                <ResponsiveImage
                  locator={`asset://${edit.frame_asset_id}`}
                  preferThumbnail
                  alt={t("storyboardClipEdit.frameProposed")}
                  fit="contain"
                  sx={{ width: THUMB_WIDTH, borderRadius: BORDER_RADIUS.sm }}
                />
                <Caption color="success">
                  {t("storyboardClipEdit.frameApproved")}
                </Caption>
              </FlexRow>
            )}
          </FlexColumn>

          <FlexColumn gap={SPACING.sm}>
            <Caption color="secondary">
              {t("storyboardClipEdit.rangeStep")}
            </Caption>
            <FlexRow sx={modelFieldSx}>
              <VideoModelSelect
                task="video_to_video"
                value={videoModel?.id ?? ""}
                provider={videoModel?.provider}
                onChange={(value) => models.pickVideoModel(asRef(value))}
              />
            </FlexRow>
            {/* Studio's short list may not hold the model that will run. */}
            {inStudio && videoModel && (
              <Caption color="secondary">
                {videoModel.name ?? videoModel.id}
              </Caption>
            )}
            <LabeledSwitch
              size="small"
              label={t("storyboardClipEdit.sendFrame")}
              description={
                takesFrame
                  ? undefined
                  : t("storyboardClipEdit.sendFrameUnavailable")
              }
              checked={sendFrame}
              disabled={!takesFrame}
              onChange={onSendFrame}
            />
            {minimum !== null && minimum > rangeSeconds + 0.001 && (
              <Caption color="secondary">
                {t("storyboardClipEdit.sliceNote", {
                  min: seconds(minimum),
                  slice: seconds(sliceSeconds)
                })}
              </Caption>
            )}
            <Caption color="secondary" data-testid="clip-range-cost">
              {money("Clip", videoModel, CLIP_RESOLUTION, sliceSeconds)}
            </Caption>
            <Caption color="secondary">
              {t("storyboardClipEdit.instructionCost")}
            </Caption>
            {!videoModel && (
              <Caption color="warning">
                {t("storyboardClipEdit.noVideoModel")}
              </Caption>
            )}
            <FlexRow gap={SPACING.sm} wrap>
              {awaitsFit && (
                <EditorButton
                  variant="contained"
                  color="primary"
                  onClick={onFinish}
                >
                  {t("storyboardClipEdit.tryAgain")}
                </EditorButton>
              )}
              <EditorButton
                variant={awaitsFit ? "outlined" : "contained"}
                color="primary"
                onClick={onRun}
                disabled={!videoModel || !hasWords || Boolean(proposal)}
                loading={preparing}
              >
                {awaitsFit
                  ? t("storyboardClipEdit.renderAgain")
                  : status === "failed"
                    ? t("storyboardClipEdit.tryAgain")
                    : t("storyboardClipEdit.renderRange")}
              </EditorButton>
              <EditorButton variant="text" color="error" onClick={onDiscard}>
                {t("storyboardClipEdit.discard")}
              </EditorButton>
            </FlexRow>
          </FlexColumn>
        </>
      )}

      {edit && status === "rendering" && (
        <FlexRow gap={SPACING.md} align="center" wrap>
          <LoadingSpinner size="small" />
          <Text size="small">{t("storyboardClipEdit.renderingRange")}</Text>
          <EditorButton variant="outlined" onClick={onStop}>
            {t("storyboardClipEdit.stop")}
          </EditorButton>
          <EditorButton variant="text" color="error" onClick={onDiscard}>
            {t("storyboardClipEdit.discard")}
          </EditorButton>
        </FlexRow>
      )}

      {edit && (status === "ready" || status === "kept") && (
        <FlexColumn gap={SPACING.sm}>
          <ToggleGroup
            exclusive
            compact
            value={compare}
            onChange={(_, value) => onCompare(value as CompareSide | null)}
            aria-label={t("storyboardClipEdit.compare")}
          >
            <ToggleOption value="before">
              {t("storyboardClipEdit.before")}
            </ToggleOption>
            <ToggleOption value="after">
              {t("storyboardClipEdit.after")}
            </ToggleOption>
          </ToggleGroup>
          {status === "ready" && (
            <FlexColumn gap={SPACING.micro}>
              <Caption color="secondary">
                {t("storyboardClipEdit.retryCost")}
              </Caption>
              <Caption color="secondary" data-testid="clip-range-cost">
                {money("Clip", videoModel, CLIP_RESOLUTION, sliceSeconds)}
              </Caption>
            </FlexColumn>
          )}
          <FlexRow gap={SPACING.sm} wrap>
            {status === "ready" && (
              <>
                {/* With a conflict or an unfitted answer, another try leads. */}
                <EditorButton
                  variant={
                    conflict || awaitsFit ? "outlined" : "contained"
                  }
                  color="primary"
                  onClick={onKeep}
                  loading={preparing}
                >
                  {t("storyboardClipEdit.keep")}
                </EditorButton>
                <EditorButton
                  variant={conflict || awaitsFit ? "contained" : "outlined"}
                  color="primary"
                  onClick={awaitsFit ? onFinish : onRun}
                  disabled={(!awaitsFit && !videoModel) || preparing}
                >
                  {t("storyboardClipEdit.tryAgain")}
                </EditorButton>
                {awaitsFit && (
                  <EditorButton
                    variant="text"
                    onClick={onRun}
                    disabled={!videoModel || preparing}
                  >
                    {t("storyboardClipEdit.renderAgain")}
                  </EditorButton>
                )}
              </>
            )}
            <EditorButton
              variant="text"
              color="error"
              onClick={onDiscard}
              disabled={preparing}
            >
              {status === "kept"
                ? t("storyboardClipEdit.remove")
                : t("storyboardClipEdit.discard")}
            </EditorButton>
          </FlexRow>
        </FlexColumn>
      )}
    </FlexColumn>
  );
};

export const ClipEditPanel = memo(ClipEditPanelInner);
