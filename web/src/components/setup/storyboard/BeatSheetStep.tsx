/**
 * Step 2 of the storyboard setup flow — the Beat Sheet.
 *
 * Always renders the two-column Beat Sheet + Project References view so the
 * creator shapes story pacing and visual continuity before turning the beats
 * into a full storyboard of shots.
 */

import React, { Suspense, lazy, memo } from "react";
import { useTranslation } from "react-i18next";

import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import StoryboardBeatSheetView from "../../../editor_host/storyboard/StoryboardBeatSheetView";
import ErrorBanner from "../../support/ErrorBanner";
import {
  AlertBanner,
  Box,
  Caption,
  EditorButton,
  FlexColumn,
  FlexRow,
  GAP,
  SPACING,
  Text,
  TextInput
} from "../../ui_primitives";
import type { GenerationModel } from "../generationEstimate";
import { REVIEW_CONTENT_WIDTH } from "../reviewStyles";
import "./BeatSheetStep.css";

// The estimate pulls in the provider price tables, so it loads on its own.
const GenerationEstimateLine = lazy(() =>
  import("../GenerationSummary").then((module) => ({
    default: module.GenerationEstimateLine
  }))
);

export interface BeatSheetStepProps {
  boardId: string;
  onRewrite: () => void;
  rewriting: boolean;
  error: string | null;
  usedFallback?: boolean;
  onKeepFallback?: () => void;
  model: GenerationModel | null;
  maxOutputTokens: number;
  readOnly?: boolean;
}

const BeatSheetStepInternal: React.FC<BeatSheetStepProps> = ({
  boardId,
  onRewrite,
  rewriting,
  error,
  usedFallback = false,
  onKeepFallback,
  model,
  maxOutputTokens,
  readOnly = false
}) => {
  const { t } = useTranslation();
  const title = useStoryboardStore(
    (state) => state.boards[boardId]?.title ?? ""
  );
  const brief = useStoryboardStore(
    (state) => state.boards[boardId]?.brief ?? ""
  );
  const beatCount = useStoryboardStore(
    (state) => state.boards[boardId]?.beats?.length ?? 0
  );
  const setTitle = useStoryboardStore((state) => state.setTitle);

  return (
    <FlexColumn gap={GAP.comfortable} fullWidth>
      {/* The heading, then one row with the rewrite and what it costs. The
          estimate is a single line whose details sit in its tooltip, as in
          the footer, so the header does not outweigh the beats below it. */}
      <FlexColumn gap={SPACING.xs}>
        <Text size="big" component="h2">
          {t("storyboardBeatSheet.stepHeading", {
            defaultValue: "Your beat sheet"
          })}
        </Text>
        <Text size="normal" color="secondary">
          {t("storyboardBeatSheet.stepSubline", {
            defaultValue:
              "Shape the beats and project references here before turning them into a storyboard."
          })}
        </Text>
      </FlexColumn>
      <FlexRow gap={GAP.comfortable} align="center" wrap>
        <EditorButton
          variant="outlined"
          size="small"
          loading={rewriting}
          disabled={readOnly || brief.trim().length === 0}
          disabledReason={
            !readOnly && brief.trim().length === 0
              ? t("storyboardBeatSheet.rewriteNeedsBrief", {
                  defaultValue: "Write a brief in step 1 first"
                })
              : undefined
          }
          tooltip={
            beatCount > 0
              ? t("storyboardBeatSheet.rewriteTooltip", {
                  defaultValue:
                    "Write a new beat sheet from the brief. It replaces the beats below."
                })
              : undefined
          }
          onClick={onRewrite}
        >
          {t("pass3_11.storyboard.review.actions.rewriteFromBrief", {
            defaultValue: "Rewrite from brief"
          })}
        </EditorButton>
        {model && (
          <Suspense fallback={null}>
            <GenerationEstimateLine
              result={t("storyboardBeatSheet.beatSheetResult", {
                count: Math.max(1, beatCount),
                defaultValue: "Outline a {{count}}-beat sheet"
              })}
              next={t("storyboardBeatSheet.beatSheetNext", {
                defaultValue: "No storyboard shots or images are generated yet."
              })}
              model={model}
              brief={brief}
              maxOutputTokens={maxOutputTokens}
              noModelCall={false}
            />
          </Suspense>
        )}
      </FlexRow>

      {error ? (
        <ErrorBanner
          title={t("storyboardBeatSheet.rewriteError", {
            defaultValue: "Could not outline the beat sheet"
          })}
          report={{
            source: "provider-call",
            summary: t("storyboardBeatSheet.rewriteError", {
              defaultValue: "Could not outline the beat sheet"
            }),
            errorText: error
          }}
        >
          {error}
        </ErrorBanner>
      ) : null}

      {usedFallback ? (
        <AlertBanner
          severity="warning"
          title={t("storyboardBeatSheet.fallbackTitle", {
            defaultValue: "Placeholder beat sheet"
          })}
        >
          <FlexRow gap={GAP.normal} align="center" wrap>
            <Caption component="span">
              {t("storyboardBeatSheet.fallbackBody", {
                defaultValue:
                  "The model returned no structured beats, so this draft was created locally from your brief."
              })}
            </Caption>
            {onKeepFallback && (
              <EditorButton
                variant="outlined"
                size="small"
                disabled={readOnly}
                onClick={onKeepFallback}
              >
                {t("pass3_11.storyboard.review.fallback.keep")}
              </EditorButton>
            )}
          </FlexRow>
        </AlertBanner>
      ) : null}

      <Box sx={{ maxWidth: REVIEW_CONTENT_WIDTH }} className="nt-web-beat-sheet-step-06714c-sx-1">
        <TextInput
          label={t("screens4_20.storyboardBoard.titleLabel", {
            defaultValue: "Title"
          })}
          value={title}
          disabled={readOnly}
          onChange={(e) => setTitle(boardId, e.target.value)}
        />
      </Box>

      <StoryboardBeatSheetView
        boardId={boardId}
        readOnly={readOnly}
        hideApplyToBoard
      />
    </FlexColumn>
  );
};

export const BeatSheetStep = memo(BeatSheetStepInternal);
BeatSheetStep.displayName = "BeatSheetStep";

export default BeatSheetStep;
