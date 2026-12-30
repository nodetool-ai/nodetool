import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMediaQuery } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import TheatersIcon from "@mui/icons-material/Theaters";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import {
  useWorkspaceTabsStore,
  type WorkspaceTab,
  type WorkspaceTabMode
} from "../../stores/WorkspaceTabsStore";
import { useStoryboardStore } from "../../editor_host/storyboard/StoryboardStore";
import { useStoryboardGenerationSubscriptions } from "../../editor_host/storyboard/StoryboardGenerationStore";
import { useStoryboardAgentBridge } from "../../editor_host/storyboard/useStoryboardAgentBridge";
import { useDirectScreenplay } from "../../editor_host/storyboard/useDirectScreenplay";
import { StoryboardEditor, type StoryboardViewProps } from "@nodetool-ai/storyboard-editor";
import { useWebStoryboardBinding } from "../../editor_host/storyboard/useStoryboardServerSync";
import { useCloudWindowStoryboardDrafts } from "../../editor_host/storyboard/useCloudWindowStoryboardDrafts";
import { useAssembleTimeline } from "../../editor_host/storyboard/useAssembleTimeline";
import { useDocumentUndoShortcuts } from "../../hooks/useDocumentUndoShortcuts";
import { useContextCommands } from "../../hooks/useContextCommands";
import type { ContextCommand } from "../../stores/CommandMenuStore";
import {
  Box,
  FlexColumn,
  FlexRow,
  TabGroup,
  ConflictBanner,
  Z_INDEX,
  SPACING
} from "../ui_primitives";
import { useDocumentConflicts } from "../../hooks/useDocumentConflicts";
import StoryboardBoard from "../../editor_host/storyboard/StoryboardBoard";
import type { StoryboardReviewRequest } from "../../editor_host/storyboard/StoryboardBoard";
import StoryboardQueueOverlay from "../../editor_host/storyboard/StoryboardQueueOverlay";
import StoryboardAgentPanel from "../../editor_host/storyboard/StoryboardAgentPanel";
import ResizableSideDock from "../chat/assistant/ResizableSideDock";
import DocumentLoadStatus from "./DocumentLoadStatus";
import { WithDocumentBar, useDocumentBarHost } from "./documentBarParts";
import { StoryboardCrossEditorBridge } from "./editor_bridges/StoryboardCrossEditorBridge";
import { SetupFlow } from "../setup/SetupFlow";
import {
  useStoryboardSetupFlow,
  useStoryboardSetupStage
} from "../setup/storyboard/useStoryboardSetupFlow";

interface StoryboardSurfaceProps {
  refId: string;
  mode: WorkspaceTabMode;
  /** Whether this tab is the focused one. Not used by the agent bridge, which
   * registers every open board by id. */
  active: boolean;
  /** The workspace tab, whose document bar tops the surface. */
  tab: WorkspaceTab;
  /** Leave out the assistant, for a host that runs no agent. */
  hideAssistant?: boolean;
}

type MobilePane = "board" | "assistant";

const MOBILE_PANES: readonly MobilePane[] = ["board", "assistant"];

const isMobilePane = (value: string): value is MobilePane =>
  (MOBILE_PANES as readonly string[]).includes(value);

/**
 * Workspace surface for a storyboard tab. `refId` is the board id. Ensures the
 * board exists in the workspace store, mounts the agent bridge (registering this
 * board under its id for the ui_storyboard_* tools) and the generation
 * subscriptions, and renders the board read-only in view mode.
 *
 * On wide screens the board and assistant sit side by side. On phones two
 * columns don't fit, so edit mode collapses to a single pane with a
 * segmented switcher; every pane stays mounted (toggled via `display`) so
 * board, chat, and scroll state survive switches and breakpoint crossings.
 *
 * The document bar spans the board and the assistant. The board fills it.
 */
export const StoryboardWorkspaceLayout = ({
  loadState,
  retry,
  refId,
  mode,
  active,
  tab,
  hideAssistant = false
}: StoryboardSurfaceProps & Pick<StoryboardViewProps, "loadState" | "retry">) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const [mobilePane, setMobilePane] = useState<MobilePane>("board");
  const mobileTabs = [
    { value: "board", label: t("i18n-next51.storyboard.board"), icon: <TheatersIcon /> },
    { value: "assistant", label: t("i18n-next51.storyboard.assistant"), icon: <AutoAwesomeIcon /> }
  ];
  const [reviewRequest, setReviewRequest] =
    useState<StoryboardReviewRequest | null>(null);
  const ensureBoard = useStoryboardStore((state) => state.ensureBoard);
  const undo = useStoryboardStore((state) => state.undo);
  const redo = useStoryboardStore((state) => state.redo);
  const boardTitle = useStoryboardStore(
    (state) => state.boards[refId]?.title ?? ""
  );
  const setTabTitle = useWorkspaceTabsStore((state) => state.setTitle);
  const selectShot = useStoryboardStore((state) => state.selectShot);

  useEffect(() => {
    ensureBoard(refId);
  }, [ensureBoard, refId]);

  useCloudWindowStoryboardDrafts(refId);

  useDocumentUndoShortcuts({
    active,
    enabled: mode !== "view" && loadState === "ready",
    onUndo: useCallback(() => undo(refId), [undo, refId]),
    onRedo: useCallback(() => redo(refId), [redo, refId]),
    menuHeading: t("i18n-next51.storyboard.menuHeading")
  });

  // Keep the tab label in sync with the board's title field.
  useEffect(() => {
    setTabTitle(refId, "storyboard", boardTitle || t("i18n-next51.storyboard.untitled"));
  }, [setTabTitle, refId, boardTitle, t]);

  useStoryboardAgentBridge(refId);
  useStoryboardGenerationSubscriptions(refId);

  const conflicts = useDocumentConflicts("storyboard", refId);
  const conflictBanner = conflicts.items.length > 0 && (
    <ConflictBanner
      conflicts={conflicts.items}
      onAccept={conflicts.accept}
      onDiscard={conflicts.discard}
      sx={{
        position: "absolute",
        top: SPACING.md,
        left: SPACING.md,
        right: SPACING.md,
        zIndex: Z_INDEX.sticky,
        // The banner reads as a document-level notice, not a full-width
        // bar: one breakpoint step wide, centred over the surface.
        maxWidth: theme.breakpoints.values.sm,
        mx: "auto"
      }}
    />
  );

  const { direct, directing, error } = useDirectScreenplay();
  const handleDirect = useCallback(
    (shotCount: number) => direct(refId, shotCount),
    [direct, refId]
  );

  // A board still in setup renders the flow in place of the board (PRD § 6.4).
  // The stage is the only signal read — a board with no stage reads `done` and
  // opens as the board, as it always did (D3).
  const setupStage = useStoryboardSetupStage(refId);
  const setupConfig = useStoryboardSetupFlow({ boardId: refId });

  const { assemble, assembling, error: assembleError } = useAssembleTimeline();
  const handleAssemble = useCallback(() => {
    void assemble(refId).catch(() => {
      // Surfaced via assembleError; swallow to keep the click handler quiet.
    });
  }, [assemble, refId]);
  const handleReviewCompleted = useCallback(
    (target: StoryboardReviewRequest) => {
      selectShot(refId, target.shotId);
      setReviewRequest(target);
      setMobilePane("board");
    },
    [refId, selectShot]
  );

  // The board takes the full width until the creator asks for the assistant.
  const [assistantOpen, setAssistantOpen] = useState(false);
  const toggleAssistant = useCallback(
    () => setAssistantOpen((open) => !open),
    []
  );
  const assistantAvailable = mode !== "view" && !hideAssistant;
  const desktopAssistant = !isMobile && assistantAvailable;

  const menuCommands = useMemo<ContextCommand[]>(() => {
    if (mode === "view" || loadState !== "ready" || setupStage !== "done") {
      return [];
    }
    const commands: ContextCommand[] = [
      { id: "assemble", label: t("i18n-next51.storyboard.assembleTimeline"), run: handleAssemble }
    ];
    if (desktopAssistant) {
      commands.push({
        id: "assistant",
        label: assistantOpen ? t("i18n-next51.storyboard.hideAssistant") : t("i18n-next51.storyboard.showAssistant"),
        run: toggleAssistant
      });
    }
    return commands;
  }, [
    mode,
    loadState,
    setupStage,
    handleAssemble,
    desktopAssistant,
    assistantOpen,
    t,
    toggleAssistant
  ]);
  useContextCommands(t("i18n-next51.storyboard.menuHeading"), menuCommands, active);

  const { host: barHost, render: documentBar } = useDocumentBarHost(tab);

  const board = useMemo(
    () => (
      <StoryboardBoard
        boardId={refId}
        readOnly={mode === "view"}
        onDirect={handleDirect}
        directing={directing}
        directError={error}
        onAssemble={handleAssemble}
        assembling={assembling}
        assembleError={assembleError}
        reviewRequest={reviewRequest}
        assistantOpen={assistantOpen}
        onToggleAssistant={desktopAssistant ? toggleAssistant : undefined}
        documentBar={documentBar}
      />
    ),
    [
      documentBar,
      assistantOpen,
      desktopAssistant,
      toggleAssistant,
      refId,
      mode,
      handleDirect,
      directing,
      error,
      handleAssemble,
      assembling,
      assembleError,
      reviewRequest
    ]
  );

  // The store seeds an empty board on mount, so rendering before the server
  // copy lands looks like a board with no shots.
  if (loadState !== "ready") {
    return (
      <WithDocumentBar tab={tab}>
        <DocumentLoadStatus
          state={loadState}
          label={t("i18n-next51.storyboard.label")}
          onRetry={retry}
        />
      </WithDocumentBar>
    );
  }

  if (setupStage !== "done") {
    return (
      <WithDocumentBar tab={tab}>
        <FlexColumn fullHeight sx={{ minHeight: 0, position: "relative" }}>
          {conflictBanner}
          <SetupFlow config={setupConfig} readOnly={mode === "view"} />
        </FlexColumn>
      </WithDocumentBar>
    );
  }

  // One tree for every width: the board keeps its place in it whether the
  // phone switcher shows or not, so crossing the breakpoint (rotating a
  // tablet, resizing a window) does not remount the board and lose an open
  // shot editor's draft.
  const mobileEdit = isMobile && mode !== "view";
  const boardVisible = !mobileEdit || mobilePane === "board";
  const assistantVisible = mobileEdit
    ? mobilePane === "assistant"
    : assistantOpen;

  const queueOverlay = (
    <StoryboardQueueOverlay
      boardId={refId}
      readOnly={mode === "view"}
      onReviewCompleted={handleReviewCompleted}
    />
  );

  return (
    <FlexColumn fullHeight sx={{ minHeight: 0, position: "relative" }}>
      {barHost}
      {conflictBanner}
      {mobileEdit && assistantAvailable && (
        <TabGroup
          tabs={mobileTabs}
          value={mobilePane}
          onChange={(value) => {
            if (isMobilePane(value)) {
              setMobilePane(value);
            }
          }}
          size="small"
          fullWidth
          sx={{
            flexShrink: 0,
            borderBottom: `1px solid ${theme.vars.palette.divider}`
          }}
        />
      )}
      <FlexRow sx={{ flex: 1, minHeight: 0 }}>
        <Box
          sx={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            position: "relative",
            display: boardVisible ? "block" : "none"
          }}
        >
          {board}
        </Box>
        {assistantAvailable && (
          // Hidden, not unmounted: the conversation survives a toggle.
          <Box
            data-testid="storyboard-assistant-dock"
            sx={{
              display: assistantVisible ? "flex" : "none",
              // A phone gives the pane the whole width; the dock sizes itself.
              flex: mobileEdit ? 1 : undefined,
              flexDirection: mobileEdit ? "column" : "row",
              minWidth: 0,
              minHeight: 0
            }}
          >
            <ResizableSideDock
              storageKey="storyboard_assistant"
              ariaLabel={t("i18n-next51.storyboard.resizeAssistant")}
              enabled={!isMobile}
            >
              <StoryboardAgentPanel boardId={refId} />
            </ResizableSideDock>
          </Box>
        )}
      </FlexRow>
      {/* A phone has no bottom panel, so the board keeps its own queue
          there. It stays up over either pane, so a running batch is visible
          from the assistant too. On wider screens renders are listed in the
          bottom panel's Generations view. */}
      {mobileEdit && queueOverlay}
    </FlexColumn>
  );
};

export default function StoryboardSurface(props: StoryboardSurfaceProps) {
  const binding = useWebStoryboardBinding(props.refId, props.mode === "view");
  return (
    <StoryboardCrossEditorBridge>
      <StoryboardEditor
        {...binding}
        slots={{
          layout: ({ loadState, retry }) =>
            <StoryboardWorkspaceLayout {...props} loadState={loadState} retry={retry} />
        }}
      />
    </StoryboardCrossEditorBridge>
  );
}
