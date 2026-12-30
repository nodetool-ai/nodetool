/**
 * StoryboardCutTimeline
 *
 * The interactive Cut tab inside a Storyboard: ensures a persisted linked
 * timeline sequence exists (creating one on the fly if needed) and mounts the
 * full {@link TimelineEditor} embedded under the storyboard's top mode bar.
 */

import React, { memo, useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";
import OpenInNewOutlinedIcon from "@mui/icons-material/OpenInNewOutlined";
import SyncOutlinedIcon from "@mui/icons-material/SyncOutlined";

import { useStoryboardStore } from "./StoryboardStore";
import {
  boardTimelineSyncSignature,
  getLastSyncedTimelineSignature,
  useEnsureBoardTimeline
} from "./useEnsureBoardTimeline";
import ErrorBanner from "../../components/support/ErrorBanner";
import {
  Box,
  Caption,
  EditorButton,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  SPACING
} from "../../components/ui_primitives";
import { useStoryboardCrossEditorSlots } from "./storyboardCrossEditorContext";

export interface StoryboardCutTimelineProps {
  boardId: string;
  onOpenTimelineTab?: () => void;
}

const LIVE_SYNC_DEBOUNCE_MS = 500;
/** The create-failure banner reads as a message, not a page-wide strip. */
const CREATE_ERROR_MAX_WIDTH = 480;

const StoryboardCutTimelineInner: React.FC<StoryboardCutTimelineProps> = ({
  boardId,
  onOpenTimelineTab
}) => {
  const { t } = useTranslation();
  const { renderCutTimelineEditor } = useStoryboardCrossEditorSlots();
  const timelineId = useStoryboardStore(
    (state) => state.boards[boardId]?.timelineId ?? null
  );
  const shotCount = useStoryboardStore(
    (state) => state.boards[boardId]?.shots.length ?? 0
  );
  const syncSignature = useStoryboardStore((state) =>
    boardTimelineSyncSignature(state.boards[boardId])
  );
  const { ensureTimeline, syncBoardIntoTimeline, creating, syncing, error } =
    useEnsureBoardTimeline();

  useEffect(() => {
    if (timelineId) {
      return;
    }
    void ensureTimeline(boardId).catch(() => {
      // Surfaced via `error` banner with a Retry action.
    });
  }, [boardId, ensureTimeline, timelineId]);

  // Live-sync beat/shot changes into the linked timeline whenever the board
  // differs from the last synced snapshot.
  useEffect(() => {
    if (!timelineId || !syncSignature) {
      return;
    }
    if (getLastSyncedTimelineSignature(boardId, timelineId) === syncSignature) {
      return;
    }
    const timer = window.setTimeout(() => {
      void syncBoardIntoTimeline(boardId);
    }, LIVE_SYNC_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [boardId, syncBoardIntoTimeline, syncSignature, timelineId]);

  const handleRetry = useCallback(() => {
    void ensureTimeline(boardId).catch(() => undefined);
  }, [boardId, ensureTimeline]);

  const handleSync = useCallback(() => {
    void syncBoardIntoTimeline(boardId);
  }, [boardId, syncBoardIntoTimeline]);

  if (!timelineId) {
    if (error && !creating) {
      return (
        <FlexColumn
          align="center"
          justify="center"
          sx={{ flex: 1, minHeight: 0, p: SPACING.xl }}
        >
          <Box sx={{ maxWidth: CREATE_ERROR_MAX_WIDTH, width: "100%" }}>
            <ErrorBanner
              title={t("storyboardCut.createFailedTitle", {
                defaultValue: "Could not create timeline"
              })}
              onRetry={handleRetry}
              report={{
                source: "operation-failure",
                summary: "Could not create storyboard timeline on the fly",
                errorText: error
              }}
            >
              {error}
            </ErrorBanner>
          </Box>
        </FlexColumn>
      );
    }

    return (
      <FlexColumn
        align="center"
        justify="center"
        sx={{ flex: 1, minHeight: 0, p: SPACING.xl }}
      >
        <LoadingSpinner
          size="small"
          text={t("storyboardCut.creating", {
            defaultValue: "Creating the timeline"
          })}
        />
      </FlexColumn>
    );
  }

  return (
    <FlexColumn
      fullWidth
      sx={{ flex: 1, minHeight: 0, overflow: "hidden" }}
      data-testid="storyboard-cut-timeline"
    >
      <FlexRow
        align="center"
        justify="space-between"
        gap={SPACING.md}
        wrap
        sx={{
          px: SPACING.lg,
          py: SPACING.xs,
          borderBottom: "1px solid",
          borderColor: "divider",
          bgcolor: "background.paper",
          flexShrink: 0
        }}
      >
        <Caption color="secondary" sx={{ flex: 1, minWidth: 0 }}>
          {shotCount === 0
            ? t("storyboardCut.linkedTimelineEmptyHint", {
                defaultValue:
                  "No shots yet. Add shots on the board, or drag clips onto the tracks."
              })
            : t("storyboardCut.linkedTimelineHint", {
                defaultValue:
                  "This cut stays linked to the storyboard and saves as you edit."
              })}
        </Caption>
        <FlexRow align="center" gap={SPACING.sm} sx={{ flexShrink: 0 }}>
          {shotCount > 0 && (
            <EditorButton
              variant="text"
              size="small"
              startIcon={<SyncOutlinedIcon />}
              loading={syncing}
              tooltip={t("storyboardCut.syncShotsTooltip", {
                defaultValue:
                  "Bring the latest shots from the board into this timeline"
              })}
              onClick={handleSync}
            >
              {syncing
                ? t("storyboardCut.syncing", { defaultValue: "Syncing…" })
                : t("storyboardCut.syncShots", { defaultValue: "Sync shots" })}
            </EditorButton>
          )}
          {onOpenTimelineTab && (
            <EditorButton
              variant="text"
              size="small"
              startIcon={<OpenInNewOutlinedIcon />}
              onClick={onOpenTimelineTab}
            >
              {t("storyboardCut.openInTab", { defaultValue: "Open in tab" })}
            </EditorButton>
          )}
        </FlexRow>
      </FlexRow>
      {error && (
        <Box sx={{ px: SPACING.lg, pt: SPACING.sm, flexShrink: 0 }}>
          <ErrorBanner
            title={t("storyboardCut.syncFailedTitle", {
              defaultValue: "Could not sync shots into the timeline"
            })}
            onRetry={handleSync}
            report={{
              source: "operation-failure",
              summary: "Could not sync storyboard into timeline",
              errorText: error
            }}
          >
            {error}
          </ErrorBanner>
        </Box>
      )}
      <Box sx={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
        <React.Suspense
          fallback={
            <FlexColumn
              align="center"
              justify="center"
              sx={{ height: "100%", p: SPACING.xl }}
            >
              <LoadingSpinner
                size="small"
                text={t("storyboardCut.loadingEditor", {
                  defaultValue: "Loading the timeline"
                })}
              />
            </FlexColumn>
          }
        >
          {renderCutTimelineEditor?.({
            sequenceId: timelineId,
            active: true,
            embedded: true
          }) ?? null}
        </React.Suspense>
      </Box>
    </FlexColumn>
  );
};

export const StoryboardCutTimeline = memo(StoryboardCutTimelineInner);
StoryboardCutTimeline.displayName = "StoryboardCutTimeline";

export default StoryboardCutTimeline;
