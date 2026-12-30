/**
 * Studio storyboard page: the existing storyboard editor (board + agent
 * panel + generation queue) inside the Studio chrome, minus the workspace
 * sidebar and tab machinery. Two Studio-specific behaviors:
 *
 * - New boards get the curated Studio models stamped on (director, still,
 *   clip), so a board generates before anyone opens a dropdown. The still and
 *   clip pickers stay, curated down to three options each; the director is
 *   pinned and its picker is hidden.
 * - Assembling navigates straight to `/studio/timeline/:id`, the product's
 *   one finishing surface.
 */

import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import {
  Box,
  EditorButton,
  FlexColumn,
  FlexRow,
  AlertBanner,
  STUDIO_ASSISTANT_WIDTH
} from "../components/ui_primitives";
import StoryboardBoard from "../editor_host/storyboard/StoryboardBoard";
import type { StoryboardReviewRequest } from "../editor_host/storyboard/StoryboardBoard";
import StoryboardAgentPanel from "../editor_host/storyboard/StoryboardAgentPanel";
import StoryboardQueueOverlay from "../editor_host/storyboard/StoryboardQueueOverlay";
import { useStoryboardStore } from "../editor_host/storyboard/StoryboardStore";
import { useStoryboardGenerationSubscriptions } from "../editor_host/storyboard/StoryboardGenerationStore";
import { useStoryboardServerSync } from "../editor_host/storyboard/useStoryboardServerSync";
import { useDocumentUndoShortcuts } from "../hooks/useDocumentUndoShortcuts";
import { useStoryboardAgentBridge } from "../editor_host/storyboard/useStoryboardAgentBridge";
import { useExtractScriptFromBoard } from "../editor_host/storyboard/useExtractScriptFromBoard";
import { useDirectScreenplay } from "../editor_host/storyboard/useDirectScreenplay";
import { useAssembleTimeline } from "../editor_host/storyboard/useAssembleTimeline";
import { SetupFlow } from "../components/setup/SetupFlow";
import {
  useStoryboardSetupFlow,
  useStoryboardSetupStage
} from "../components/setup/storyboard/useStoryboardSetupFlow";
import DocumentLoadStatus from "../components/workspace/DocumentLoadStatus";
import type { DocumentLoadState } from "../stores/documentSync";
import StudioShell from "./StudioShell";
import {
  STUDIO_CLIP_MODEL,
  STUDIO_DIRECTOR_MODEL,
  STUDIO_STILL_MODEL
} from "./curatedModels";

/** Stamp the curated models onto a board that has none selected. */
const useStudioModelPolicy = (
  boardId: string,
  loadState: DocumentLoadState
): void => {
  const hasAnyModel = useStoryboardStore((state) => {
    const board = state.boards[boardId];
    return board
      ? Boolean(board.directorModel || board.imageModel || board.videoModel)
      : null;
  });
  useEffect(() => {
    if (loadState === "ready" && hasAnyModel === false) {
      const store = useStoryboardStore.getState();
      store.setDirectorModel(boardId, STUDIO_DIRECTOR_MODEL);
      store.setImageModel(boardId, STUDIO_STILL_MODEL);
      store.setVideoModel(boardId, STUDIO_CLIP_MODEL);
    }
  }, [hasAnyModel, boardId, loadState]);
};

const StudioStoryboardPage = () => {
  const { t } = useTranslation();
  const { boardId = "" } = useParams<{ boardId: string }>();
  const theme = useTheme();
  const navigate = useNavigate();
  const ensureBoard = useStoryboardStore((state) => state.ensureBoard);
  const [reviewRequest, setReviewRequest] =
    useState<StoryboardReviewRequest | null>(null);
  const title = useStoryboardStore(
    (state) => state.boards[boardId]?.title ?? ""
  );

  useEffect(() => {
    ensureBoard(boardId);
  }, [ensureBoard, boardId]);

  const [retryToken, setRetryToken] = useState(0);
  const loadState = useStoryboardServerSync(boardId, retryToken);
  useStoryboardAgentBridge(boardId);
  useStoryboardGenerationSubscriptions(boardId);
  useStudioModelPolicy(boardId, loadState);

  // The board's undo buttons advertise ⌘Z; the page is the only surface, so
  // it is always the active one.
  const undo = useStoryboardStore((state) => state.undo);
  const redo = useStoryboardStore((state) => state.redo);
  useDocumentUndoShortcuts({
    active: true,
    enabled: loadState === "ready",
    onUndo: useCallback(() => undo(boardId), [undo, boardId]),
    onRedo: useCallback(() => redo(boardId), [redo, boardId])
  });

  // A board still in setup renders the flow inside the Studio chrome, at the
  // stage the document carries (PRD § 6.4). A board with no stage reads `done`
  // and opens as the board (D3).
  const setupStage = useStoryboardSetupStage(boardId);
  // Studio boards carry a linked script, and it is extracted when the creator
  // leaves the review step — from the screenplay they reviewed, not the
  // Director's first draft (PRD D9, criterion 6).
  const { extract } = useExtractScriptFromBoard();
  const extractReviewed = useCallback(async () => {
    // A second pass through review re-projects the script it already made.
    await extract(boardId, { open: false, relink: true });
  }, [boardId, extract]);
  const setupConfig = useStoryboardSetupFlow({
    boardId,
    onReviewed: extractReviewed
  });

  const { direct, directing, error: directError } = useDirectScreenplay();
  const handleDirect = useCallback(
    (shotCount: number) => direct(boardId, shotCount),
    [direct, boardId]
  );

  const { assemble, assembling, error: assembleError } = useAssembleTimeline();
  const [assemblyNotice, setAssemblyNotice] = useState<{
    sequenceId: string;
    warnings: string[];
  } | null>(null);
  const handleAssemble = useCallback(() => {
    setAssemblyNotice(null);
    void assemble(boardId)
      .then((result) => {
        if (result.warnings.length > 0) {
          setAssemblyNotice({
            sequenceId: result.sequenceId,
            warnings: result.warnings
          });
        } else {
          navigate(`/studio/timeline/${result.sequenceId}`);
        }
      })
      .catch(() => {
        // Surfaced via assembleError; swallow to keep the click handler quiet.
      });
  }, [assemble, boardId, navigate]);

  if (loadState !== "ready") {
    return (
      <StudioShell title={title || t("screen_remaining.studio.storyboard")}>
        <DocumentLoadStatus
          state={loadState}
          label={t("screen_remaining.studio.storyboard")}
          onRetry={() => setRetryToken((value) => value + 1)}
          onClose={() => navigate("/workspace")}
          closeLabel={t("screen_remaining.studio.backToWorkspace")}
        />
      </StudioShell>
    );
  }

  if (setupStage !== "done") {
    return (
      <StudioShell title={title || t("screen_remaining.studio.untitledStoryboard")}>
        <SetupFlow config={setupConfig} />
      </StudioShell>
    );
  }

  return (
    <StudioShell
      title={title || t("screen_remaining.studio.untitledStoryboard")}
      surfaceLabel={t("screen_remaining.studio.storyboard")}
    >
      {assemblyNotice && (
        <AlertBanner
          severity="warning"
          title={t("screen_remaining.studio.timelineOmissions")}
          action={
            <EditorButton
              onClick={() =>
                navigate(`/studio/timeline/${assemblyNotice.sequenceId}`)
              }
            >
              {t("screen_remaining.studio.openTimeline")}
            </EditorButton>
          }
        >
          {assemblyNotice.warnings.join(" ")}
        </AlertBanner>
      )}
      <FlexRow
        sx={{
          flex: 1,
          minHeight: 0,
          position: "relative"
        }}
      >
        <StoryboardQueueOverlay
          boardId={boardId}
          onReviewCompleted={(target) => {
            useStoryboardStore.getState().selectShot(boardId, target.shotId);
            setReviewRequest(target);
          }}
        />
        <Box sx={{ flex: 1, minWidth: 0, minHeight: 0 }}>
          <StoryboardBoard
            boardId={boardId}
            readOnly={false}
            onDirect={handleDirect}
            directing={directing}
            directError={directError}
            onAssemble={handleAssemble}
            onOpenTimeline={(timelineId) =>
              navigate(`/studio/timeline/${timelineId}`)
            }
            assembling={assembling}
            assembleError={assembleError}
            reviewRequest={reviewRequest}
          />
        </Box>
        <FlexColumn
          fullHeight
          sx={{
            width: STUDIO_ASSISTANT_WIDTH,
            flexShrink: 0,
            minHeight: 0,
            borderLeft: `1px solid ${theme.vars.palette.divider}`
          }}
        >
          <StoryboardAgentPanel boardId={boardId} />
        </FlexColumn>
      </FlexRow>
    </StudioShell>
  );
};

export default StudioStoryboardPage;
