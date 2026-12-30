/**
 * StoryboardPreview
 *
 * Plays a whole board in shot order: clips where they exist, held keyframe
 * stills where they do not. The cut is an in-memory sequence handed to
 * {@link TimelineRenderer}, so nothing is written to the timeline library.
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";

import StoryboardCutTimeline from "./StoryboardCutTimeline";
import { useStoryboardCrossEditorSlots } from "./storyboardCrossEditorContext";
import {
  BORDER_RADIUS,
  Box,
  Caption,
  FlexColumn,
  FlexRow,
  PADDING,
  SPACING,
  EmptyState
} from "../../components/ui_primitives";
import { workspaceStoryboardStore, useOptionalStoryboardInstance } from "./StoryboardStore";
import { useStoryboardPreview } from "@nodetool-ai/storyboard-editor/previewSequence";
import "./StoryboardPreview.css";

/** Grows with the window, so the player stays the board's main picture. */
const PREVIEW_HEIGHT = "max(400px, 60vh)";

const emptySx = {
  width: "100%",
  border: "1px dashed",
  borderColor: "divider",
  borderRadius: BORDER_RADIUS.sm,
  padding: PADDING.comfortable,
  textAlign: "center"
} as const;

/** A localized summary, dropping the zero-count parts. */
const statusLine = (
  t: ReturnType<typeof useTranslation>["t"],
  clipCount: number,
  stillCount: number,
  skippedCount: number
): string => {
  const parts = [t("screens4_21.storyboardPreview.shots", { count: clipCount })];
  if (stillCount > 0) {
    parts.push(t("screens4_21.storyboardPreview.stills", { count: stillCount }));
  }
  if (skippedCount > 0) {
    parts.push(
      t("screens4_21.storyboardPreview.notRendered", { count: skippedCount })
    );
  }
  return parts.join(" · ");
};

interface StoryboardPreviewProps {
  boardId: string;
  /** Player height: px, or any CSS length. */
  height?: number | string;
  /**
   * Mount the full interactive TimelineEditor backed by an on-the-fly linked
   * timeline instead of the read-only preview player.
   */
  interactive?: boolean;
  onOpenTimelineTab?: () => void;
}

const StoryboardPreviewInner: React.FC<StoryboardPreviewProps> = ({
  boardId,
  height = PREVIEW_HEIGHT,
  interactive = false,
  onOpenTimelineTab
}) => {
  const { t } = useTranslation();
  const { renderStoryboardPlayer } = useStoryboardCrossEditorSlots();
  const store = useOptionalStoryboardInstance()?.store ?? workspaceStoryboardStore;
  const preview = useStoryboardPreview(store, boardId, !interactive);

  if (interactive) {
    return (
      <StoryboardCutTimeline
        boardId={boardId}
        onOpenTimelineTab={onOpenTimelineTab}
      />
    );
  }

  if (!preview) {
    return (
      <Box sx={emptySx} className="storyboard-preview storyboard-preview--empty">
        <EmptyState
          size="small"
          title={t("screens4_21.storyboardPreview.emptyTitle")}
          description={t("screens4_21.storyboardPreview.emptyDescription")}
        />
      </Box>
    );
  }

  return (
    <FlexColumn gap={SPACING.sm} className="storyboard-preview">
      <Box sx={{ height }} className="nt-web-storyboard-preview-0023e0-sx-1">
        {renderStoryboardPlayer?.({
          scene: preview,
          ariaLabel: t("screens4_21.storyboardPreview.playerLabel")
        }) ?? null}
      </Box>
      <FlexRow gap={SPACING.sm} align="center">
        <Caption color="secondary">
          {statusLine(
            t,
            preview.shotCount,
            preview.stillShotIds.length,
            preview.skippedShotIds.length
          )}
        </Caption>
      </FlexRow>
    </FlexColumn>
  );
};

export const StoryboardPreview = memo(StoryboardPreviewInner);
StoryboardPreview.displayName = "StoryboardPreview";

export default StoryboardPreview;
