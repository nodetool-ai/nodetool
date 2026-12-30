/** @jsxImportSource @emotion/react */
import { timelineColorSpaceError } from "@nodetool-ai/timeline";
import { UnsupportedTimeline } from "./UnsupportedTimeline";
/**
 * TimelineEditor — top-level page shell for the timeline route.
 *
 * Layout (top → bottom):
 *   Workspace tab row (document actions, workspace menu)
 *   DockCanvas: Script | Program + Source over Timeline | Inspector group
 *   BottomStatusBar (32 px)
 *
 * On desktop the panels sit in the shared dock (`stores/dock`, the one the
 * game editor uses). `TimelineDockLayout` defines the panels and the built-in
 * workspaces: Editing, Script, Assistant and Review. Panels move, group,
 * resize and maximize, and the layout is saved per user.
 *
 * DAW mode (the Workspace menu, Alt+M) puts `DawWorkspace` in the Program panel
 * and takes the Source, Timeline and Script panels out of the dock: a
 * transport strip (the preview mounted audio-only), the tracks, and a
 * resizable dock with the mixer, the device chain, the piano roll and harmony.
 *
 * Simple mode, the default, has no dock: the document bar carries the
 * format chips and the Simple / Expert switch, the preview sits over the
 * tracks, and the tracks keep their essential controls. The DAW, the
 * workspaces, the side panels and the status bar are Expert mode's. The
 * choice is kept per user (`stores/timeline/TimelineEditorMode`).
 *
 * On phones there is no room for a dock: the preview takes the full width, so
 * preview and tracks — the two surfaces you need simultaneously to edit — stay
 * stacked and both usable. Inspector / Assistant / History / Script move into
 * a bottom sheet opened from the status bar, mirroring how mobile video
 * editors slide property panels over the timeline.
 *
 * Loading: shows LoadingSpinner centred in the preview region.
 * Not-found / error: shows EmptyState in the preview only; route and editor
 * chrome (tracks, inspector, status bar) stay mounted so the URL remains stable.
 */

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { noteEditorModeSet } from "../../../lib/analytics";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";

import {
  AlertBanner,
  Button,
  ConflictBanner,
  Dialog,
  EditorButton,
  EmptyState,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  MOTION,
  MobileBottomSheet,
  ProgressBar,
  SPACING,
  TabGroup,
  Text,
  type TabItem,
  ToolbarIconButton,
  ResizeHandle,
  Z_INDEX
} from "../../../components/ui_primitives";
import ReportBugButton from "../../../components/support/ReportBugButton";
import ErrorBanner from "../../../components/support/ErrorBanner";
import { useDocumentConflicts } from "../../../hooks/useDocumentConflicts";
import { useNotificationStore } from "../../../stores/NotificationStore";
import {
  exportTimelineMedia,
  exportTimelineFcpxml,
  exportTimelinePremiere,
  exportTimelineZip
} from "../../../utils/timelineBundle";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import CloseOutlinedIcon from "@mui/icons-material/CloseOutlined";
import DashboardOutlinedIcon from "@mui/icons-material/DashboardOutlined";
import HistoryOutlinedIcon from "@mui/icons-material/HistoryOutlined";
import SubtitlesOutlinedIcon from "@mui/icons-material/SubtitlesOutlined";
import TuneOutlinedIcon from "@mui/icons-material/TuneOutlined";
import PianoOutlinedIcon from "@mui/icons-material/PianoOutlined";

import { TimelineDocumentBar } from "./TimelineDocumentBar";
import { TimelineLayoutMenu } from "./TimelineLayoutMenu";
import { formatActionShortcut } from "@nodetool-ai/timeline-editor/components/timelineKeymap";
import { useGlobalCombo } from "../../../stores/KeyPressedStore";
import { isMac } from "../../../utils/platform";
import { useSettingsStore } from "../../../stores/SettingsStore";
import type { WorkspaceTab } from "../../../stores/WorkspaceTabsStore";
import { TimelineGenerateDialog } from "./TimelineGenerateDialog";
import { ProjectSettingsDialog } from "./ProjectSettingsDialog";
import { AdaptFormatDialog } from "./AdaptFormatDialog";
import { ExportVideoDialog } from "./ExportVideoDialog";
import type { ExportVideoChoice } from "./ExportVideoDialog";
import SaveToFolderMenu from "../../../components/assets/SaveToFolderMenu";
import {
  useCreateTimeline,
  useTimeline,
  useTimelines
} from "../../../hooks/useTimelineSequence";
import { TracksRegion } from "@nodetool-ai/timeline-editor/views/Tracks/TracksRegion";
import { PianoRollPanel } from "@nodetool-ai/timeline-editor/midi";
import {
  useTimelineUIStore,
  useTimelineUIStoreApi,
  type TimelineUIState
} from "../TimelineUIStore";
import { useTimelineStore, useTimelineStoreApi } from "../TimelineStore";
import {
  useAssetsSelectedAsset,
  useLibrarySelectedAsset
} from "../../../stores/AssetGridStore";
import { usePanelStore } from "../../../stores/PanelStore";
import { TimelineEditor as PackagedTimelineEditor } from "@nodetool-ai/timeline-editor";
import { useWebEditorHost } from "../../webEditorHost";
import { createWebTimelineServices } from "../webTimelineServices";
import { WebTimelineScope } from "../TimelineInstance";
import { WebTimelineBindings } from "../WebTimelineBindings";
import { TimelineTranscriptProvider } from "../TimelineTranscriptStore";
import { trpc } from "../../../trpc/client";
import { VideoLandingStrip } from "../../../components/setup/video/VideoLandingStrip";
import { useReattachSequenceJobs } from "../hooks/useReattachSequenceJobs";
import { PreviewArea } from "@nodetool-ai/timeline-editor/views/preview/PreviewArea";
import { DawWorkspace } from "@nodetool-ai/timeline-editor/daw";
import { TrackInstrumentPanel } from "./Tracks/TrackInstrumentPanel";

const renderFallbackInstrument = (trackId: string) => (
  <TrackInstrumentPanel trackId={trackId} />
);
import { FieldDensityContext } from "../../../components/ui_primitives";
import { TimelineInstrumentsPanel } from "./TimelineInstrumentsPanel";
import { TimelineInspector } from "./Inspector/TimelineInspector";
import {
  TimelineAiPanel,
  TimelineColorPanel,
  TimelineEffectControlsPanel,
  TimelineMotionPanel
} from "./Inspector/TimelineClipPanels";
import { SourceViewerPanel } from "./SourceViewerPanel";
import MovieFilterOutlinedIcon from "@mui/icons-material/MovieFilterOutlined";
import TimelineAgentPanel from "./TimelineAgentPanel";
import TimelineVersionHistoryPanel from "./TimelineVersionHistoryPanel";
import TimelineStoryboardPanel from "./storyboard/TimelineStoryboardPanel";
import { useTimelineAgentBridge } from "../useTimelineAgentBridge";
import { useTimelineMenuCommands } from "../hooks/useTimelineMenuCommands";
import { TimelineScriptPanel } from "../TimelineScriptPanel";
import {
  useLinkedScriptId,
  useLinkedScriptSync
} from "../../timelineScript";
import { useLinkedBoardIds } from "../../timelineShots";
import { useHasScript } from "@nodetool-ai/timeline-editor/hooks/useHasScript";
import { useTimelineLayoutStore } from "../TimelineLayoutStore";
import {
  TimelineSimpleModeContext,
  useTimelineEditorMode
} from "../TimelineEditorMode";
import {
  MAX_FIXED_TRACKS_HEIGHT_PX,
  MAX_LEFT_PANE_WIDTH_PX,
  MAX_RIGHT_PANE_WIDTH_PX,
  MIN_FIXED_TRACKS_HEIGHT_PX,
  MIN_LEFT_PANE_WIDTH_PX,
  MIN_RIGHT_PANE_WIDTH_PX,
  useTimelineFixedLayout,
  type TimelineRightPaneTab,
  type TimelineWorkspaceLayout
} from "../stores/TimelineFixedLayoutStore";
import { useTimelineDockLayoutStore } from "../stores/useTimelineDockLayoutStore";
import type { TimelinePanelId } from "@nodetool-ai/timeline-editor/stores/TimelineDockLayout";
import { DockCanvas, type DockMaximizeController } from "../../../components/dock/DockCanvas";
import { useDockPresentation, type DockPanelView } from "../../../components/dock/useDockPresentation";
import { timelinePanelRegistrations } from "@nodetool-ai/timeline-editor/views/dock/timelinePanels";
import { TimelineTracksPanel } from "@nodetool-ai/timeline-editor/preview";
import {
  TimelineDockContext,
  createTimelineDockController,
  findFocusedDockGroup,
  focusDockPanel,
  type TimelineDockController
} from "@nodetool-ai/timeline-editor/components/dock/timelineDockController";
import { useTimelineDockCommands } from "../hooks/useTimelineDockCommands";
import { CodePanel } from "./CodePanel";
import TimelineShotPanel, {
  useHasSelectedShotClip
} from "../shot/TimelineShotPanel";
import TimelineLinkedBoards from "./shot/TimelineLinkedBoards";
import { useTimelineHasCode } from "../../../serverState/useTimelineCode";
import CodeIcon from "@mui/icons-material/Code";
import { useTimelineClipFocus } from "../hooks/useTimelineClipFocus";
import { useWorkflowFreshnessCheck } from "../hooks/useWorkflowFreshnessCheck";
import { useTimelineGenerationSubscriptions } from "../useGenerateClip";
import { useCloudWindowTimelineDrafts } from "../hooks/useCloudWindowTimelineDrafts";
import { useTimelineSave } from "@nodetool-ai/timeline-editor/hooks/useTimelineSave";
import { useTimelineExport } from "@nodetool-ai/timeline-editor/hooks/useTimelineExport";
import { useTimelineIsMobile } from "@nodetool-ai/timeline-editor/hooks/useTimelineIsMobile";
import { useGuardedPanelTab } from "../hooks/useGuardedPanelTab";
import { ensureBundledFontsLoaded } from "@nodetool-ai/timeline-editor/components/preview/fontLoading";

// The `@font-face` rules for the bundled corpus, pointing at the same files
// the server rasterizer registers (D8). Imported by the editor rather than
// globally so a session that never opens a timeline never fetches them.
import "@nodetool-ai/timeline-editor/fonts.css";

/** Phone drag handle — 6px is under any reasonable touch target. */
const TOUCH_HANDLE_HEIGHT_PX = SPACING.xxl * 4;
/** Desktop hairline divider height (1px visual, 8px hit area). */
const HAIRLINE_DIVIDER_PX = 1;
/** Fallback tracks height before ResizeObserver measures the editor column. */
const DEFAULT_TRACKS_HEIGHT_PX = 320;
const MIN_TRACKS_HEIGHT_PX = MIN_FIXED_TRACKS_HEIGHT_PX;
const MAX_TRACKS_HEIGHT_PX = MAX_FIXED_TRACKS_HEIGHT_PX;
/** The preview row never shrinks below this while the tracks panel grows. */
const MIN_PREVIEW_HEIGHT_PX = 160;
/** Target tracks share of editor height so preview caps around 45% at 1280×720. */
const AUTO_TRACKS_HEIGHT_RATIO = 0.55;
/** Arrow-key step for keyboard resizing (px) */
const KEYBOARD_RESIZE_STEP_PX = 20;
/** Bottom dock height, in px, that shows an expanded instrument track's keyboard. */
const EXPANDED_INSTRUMENT_BOTTOM_PX = 420;
/** The panels that always have something to show, so they mount before first activation. */
const EAGER_DOCK_PANELS: readonly TimelinePanelId[] = ["program", "tracks"];

const clampTracksHeight = (height: number): number =>
  Math.min(MAX_TRACKS_HEIGHT_PX, Math.max(MIN_TRACKS_HEIGHT_PX, Math.round(height)));

const clampLeftPaneWidth = (width: number): number =>
  Math.min(MAX_LEFT_PANE_WIDTH_PX, Math.max(MIN_LEFT_PANE_WIDTH_PX, Math.round(width)));

const clampRightPaneWidth = (width: number): number =>
  Math.min(MAX_RIGHT_PANE_WIDTH_PX, Math.max(MIN_RIGHT_PANE_WIDTH_PX, Math.round(width)));

const hairlineVerticalHandleSx = (theme: Theme) => ({
  mx: -SPACING.xs,
  zIndex: Z_INDEX.dropdown,
  "&::before": {
    content: '""',
    position: "absolute",
    top: 0,
    bottom: 0,
    left: "50%",
    width: "1px",
    transform: "translateX(-50%)",
    backgroundColor: theme.vars.palette.divider,
    transition: MOTION.background,
    pointerEvents: "none"
  },
  "&:hover::before, &[data-dragging='true']::before": {
    width: "2px",
    backgroundColor: theme.vars.palette.primary.main
  }
});

const hairlineHorizontalHandleSx = (theme: Theme) => ({
  my: -SPACING.xs,
  zIndex: Z_INDEX.dropdown,
  "&::before": {
    content: '""',
    position: "absolute",
    left: 0,
    right: 0,
    top: "50%",
    height: "1px",
    transform: "translateY(-50%)",
    backgroundColor: theme.vars.palette.divider,
    transition: MOTION.background,
    pointerEvents: "none"
  },
  "&:hover::before, &[data-dragging='true']::before": {
    height: "2px",
    backgroundColor: theme.vars.palette.primary.main
  }
});

const fixedPaneHeaderSx = {
  height: 36,
  flexShrink: 0,
  px: SPACING.md,
  borderBottom: 1,
  borderColor: "divider",
  bgcolor: "background.paper"
};

const editorStyles = (theme: Theme) =>
  css({
    width: "100%",
    height: "100%",
    overflow: "hidden",
    backgroundColor: theme.vars.palette.background.default,
    "&& .MuiOutlinedInput-root:not(.Mui-focused):not(.Mui-error)": {
      "& .MuiOutlinedInput-notchedOutline": { borderColor: "transparent" },
      "&:hover:not(.Mui-disabled) .MuiOutlinedInput-notchedOutline": {
        borderColor: theme.vars.palette.divider
      }
    }
  });

const middleAreaStyles = (theme: Theme) =>
  css({
    overflow: "hidden",
    borderBottom: `1px solid ${theme.vars.palette.divider}`
  });

const previewRegionStyles = (theme: Theme) =>
  css({
    overflow: "hidden",
    backgroundColor: theme.vars.palette.background.default,
    borderRight: `1px solid ${theme.vars.palette.divider}`,
    alignItems: "center",
    justifyContent: "center"
  });

/** Human-readable label for the current export phase. */
function exportPhaseLabel(
  progress: { phase: string; frame: number; totalFrames: number } | null,
  t: (key: string, options?: Record<string, unknown>) => string
): string {
  if (!progress) return t("i18n-next25.timeline.export.preparing");
  switch (progress.phase) {
    case "audio":
      return t("i18n-next25.timeline.export.mixingAudio");
    case "video":
      return t("i18n-next25.timeline.export.encodingFrame", { frame: progress.frame, totalFrames: progress.totalFrames });
    case "finalizing":
      return t("i18n-next25.timeline.export.finalizing");
    default:
      return t("i18n-next25.timeline.export.preparing");
  }
}

const PreviewRegion: React.FC<{
  isLoading: boolean;
  sequenceUnavailable: boolean;
  onRetryFetch?: () => void;
  onCreateNewSequence?: () => void;
  createSequencePending?: boolean;
  createSequenceErrorMessage?: string | null;
  /** Phone layout: the preview owns the whole row, no inspector beside it. */
  fullWidth?: boolean;
}> = memo(({
  isLoading,
  sequenceUnavailable,
  onRetryFetch,
  onCreateNewSequence,
  createSequencePending,
  createSequenceErrorMessage,
  fullWidth = false
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  // Canvas size + fps come from the store — the single source of truth the
  // compositor and the export already read — so Project settings changes show
  // up in the preview immediately, without waiting on a query refetch.
  const { fps, width, height } = useTimelineStore(
    useShallow((s) => ({ fps: s.fps, width: s.width, height: s.height }))
  );
  return (
    <FlexColumn
      css={previewRegionStyles(theme)}
      fullHeight
      sx={
        fullWidth
          ? { flex: "1 1 auto", minWidth: 0, minHeight: 0, borderRight: "none" }
          : { flex: "1 1 55%", minWidth: 0, minHeight: 0, width: 0 }
      }
    >
      {isLoading ? (
        <LoadingSpinner text={t("i18n-next25.timeline.loadingSequence")} />
      ) : sequenceUnavailable ? (
        <FlexColumn
          align="center"
          justify="center"
          gap={2}
          sx={{ flex: 1, width: "100%", px: 2 }}
        >
          <EmptyState
            variant="error"
            title={t("i18n-next25.timeline.sequenceNotFound")}
            description={t("i18n-next25.timeline.sequenceUnavailableDescription")}
          />
          <FlexRow gap={1} align="center" justify="center" sx={{ flexWrap: "wrap" }}>
            {onRetryFetch ? (
              <EditorButton
                variant="outlined"
                size="small"
                onClick={onRetryFetch}
                disabled={createSequencePending}
                aria-label={t("i18n-next25.timeline.retryLoadingSequence")}
              >
                {t("i18n-next25.timeline.retry")}
              </EditorButton>
            ) : null}
            {onCreateNewSequence ? (
              <EditorButton
                variant="contained"
                size="small"
                onClick={onCreateNewSequence}
                loading={createSequencePending}
                aria-label={t("i18n-next25.timeline.createNewSequence")}
              >
                {createSequencePending ? t("i18n-next25.timeline.creating") : t("i18n-next25.timeline.newSequence")}
              </EditorButton>
            ) : null}
          </FlexRow>
          {createSequenceErrorMessage ? (
            <ErrorBanner
              report={{
                source: "operation-failure",
                summary: t("i18n-next25.timeline.createSequenceFailed"),
                errorText: createSequenceErrorMessage
              }}
            >
              {createSequenceErrorMessage}
            </ErrorBanner>
          ) : null}
        </FlexColumn>
      ) : (
        <PreviewArea
          fps={fps}
          sequenceWidth={width}
          sequenceHeight={height}
        />
      )}
    </FlexColumn>
  );
});
PreviewRegion.displayName = "PreviewRegion";

type InspectorTab = TimelineUIState["panelTab"];

const INSPECTOR_TABS = [
  { value: "inspector", label: "Inspector", icon: <TuneOutlinedIcon fontSize="small" /> },
  { value: "instrument", label: "Instruments", icon: <PianoOutlinedIcon fontSize="small" /> },
  { value: "source", label: "Source", icon: <MovieFilterOutlinedIcon fontSize="small" /> },
  { value: "agent", label: "Assistant", icon: <AutoAwesomeIcon fontSize="small" /> },
  { value: "history", label: "History", icon: <HistoryOutlinedIcon fontSize="small" /> }
];

const SCRIPT_TAB = {
  value: "script",
  label: "Script",
  icon: <SubtitlesOutlinedIcon fontSize="small" />
};

const CODE_TAB = {
  value: "code",
  label: "Code",
  icon: <CodeIcon fontSize="small" />
};

/** What the timeline holds right now that gives its contextual panels something to show. */
const useContextualPanelFlags = (): {
  hasMidiTrack: boolean;
  hasSourceAsset: boolean;
  hasShotClip: boolean;
} => {
  const hasMidiTrack = useTimelineStore((s) => s.tracks.some((track) => track.type === "midi"));
  const activeExplorer = usePanelStore((s) => s.panel.activeView);
  const assetsAsset = useAssetsSelectedAsset();
  const libraryAsset = useLibrarySelectedAsset();
  const hasSourceAsset = activeExplorer === "assets"
    ? assetsAsset !== null
    : activeExplorer === "library" && libraryAsset !== null;
  const hasShotClip = useHasSelectedShotClip();
  return { hasMidiTrack, hasSourceAsset, hasShotClip };
};

const useAvailableInspectorTabs = (
  tab: InspectorTab,
  hasScript = false,
  hasCode = false,
  hideAssistant = false
): { tabs: TabItem[]; activeTab: InspectorTab } => {
  const { hasMidiTrack, hasSourceAsset } = useContextualPanelFlags();
  const tabs = INSPECTOR_TABS.filter((item) =>
    (item.value !== "instrument" || hasMidiTrack) &&
    (item.value !== "source" || hasSourceAsset) &&
    (item.value !== "agent" || !hideAssistant)
  );
  if (hasScript) {
    tabs.push(SCRIPT_TAB);
  }
  if (hasCode) {
    tabs.push(CODE_TAB);
  }
  const activeTab = tabs.some((item) => item.value === tab) ? tab : "inspector";
  return { tabs, activeTab };
};

/** The dock panel each `panelTab` request opens. The phone sheet shows the tab itself. */
const PANEL_TAB_DOCK_ID: Record<InspectorTab, TimelinePanelId> = {
  inspector: "inspector",
  effectControls: "effectControls",
  motion: "motion",
  color: "color",
  ai: "ai",
  shot: "shot",
  source: "source",
  instrument: "instruments",
  agent: "assistant",
  history: "history",
  script: "transcript",
  code: "code"
};

/**
 * Phone-only bottom sheet holding the panels that don't fit beside the
 * preview: Inspector, Assistant, History, and the Script transcript when the
 * sequence has one. Opened from the status bar; the tabs sit in the sheet
 * header so switching panels never costs a close/reopen.
 *
 * `MobileBottomSheet` unmounts its content on close (`keepMounted: false`), so
 * the tab choice is held here — reopening lands where the user left off.
 */
const MobilePanelSheet: React.FC<{
  open: boolean;
  onClose: () => void;
  sequenceId: string | undefined;
  tab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  hideAssistant?: boolean;
}> = memo(({ open, onClose, sequenceId, tab, onTabChange, hideAssistant = false }) => {
  const { t } = useTranslation();
  const hasScript = useHasScript();
  const hasCode = useTimelineHasCode(sequenceId);
  const { tabs, activeTab } = useAvailableInspectorTabs(
    tab,
    hasScript,
    hasCode,
    hideAssistant
  );
  useEffect(() => {
    if (activeTab !== tab) onTabChange(activeTab);
  }, [activeTab, tab, onTabChange]);

  const tabRail = (
    <TabGroup
      tabs={tabs}
      value={activeTab}
      onChange={(value) => onTabChange(value as InspectorTab)}
      size="small"
    />
  );

  return (
    <MobileBottomSheet
      open={open}
      onClose={onClose}
      headerExtras={tabRail}
      // Short enough that the preview stays visible above it — you adjust a
      // clip's transform or colour by watching the frame, not the form.
      maxHeight="62vh"
      showDragHandle
      showClose={false}
      ariaLabel={t("i18n-next119.timeline.panels")}
    >
      <FlexColumn fullWidth sx={{ height: "52vh", minHeight: 0 }}>
        {activeTab === "inspector" ? (
          <TimelineInspector consolidated />
        ) : activeTab === "instrument" ? (
          <TimelineInstrumentsPanel />
        ) : activeTab === "source" ? (
          <SourceViewerPanel />
        ) : activeTab === "agent" && !hideAssistant ? (
          <TimelineAgentPanel />
        ) : activeTab === "script" ? (
          <TimelineScriptPanel />
        ) : activeTab === "code" ? (
          <CodePanel />
        ) : (
          <TimelineVersionHistoryPanel sequenceId={sequenceId} />
        )}
      </FlexColumn>
    </MobileBottomSheet>
  );
});
MobilePanelSheet.displayName = "MobilePanelSheet";

/** Saves now. The keyboard store sorts a combo's keys. */
const SAVE_COMBO = isMac() ? "meta+s" : "control+s";

interface TimelineEditorProps {
  /**
   * Sequence id to load. When omitted, falls back to the `:sequenceId`
   * route param so existing `/timeline/:sequenceId` routes keep working.
   * The workspace shell passes this explicitly (tab.ref) so the editor can
   * run outside the router.
   */
  sequenceId?: string;
  /**
   * Whether this editor is the focused/visible surface. Drives which instance
   * receives imperative undo/redo and save actions. Defaults to `true` for the
   * standalone route; the workspace tab passes its active flag.
   */
  active?: boolean;
  /**
   * The workspace tab, when the editor is a tab's surface. Its document bar
   * then carries the tab title and the View/Edit switch.
   */
  tab?: WorkspaceTab;
  /**
   * Hide the top TimelineDocumentBar when embedded inside another surface's
   * mode shell (such as the Storyboard editor's Cut tab).
   */
  embedded?: boolean;
  /**
   * Hide NodeTool's built-in assistant drawer, toggle, dock panel, and
   * shortcuts (e.g. when embedded in an external host such as Pi Roam).
   */
  hideAssistant?: boolean;
}

/** Keeps the linked script loaded and reconciled into this timeline. */
const LinkedScriptSync: React.FC<{ scriptId: string }> = ({ scriptId }) => {
  useLinkedScriptSync(scriptId);
  return null;
};

const TimelineEditorBody: React.FC<TimelineEditorProps> = memo(({
  sequenceId: sequenceIdProp,
  active = true,
  tab,
  embedded = false,
  hideAssistant = false
}) => {
  const { t } = useTranslation();
  const { sequenceId: sequenceIdParam } = useParams<{ sequenceId: string }>();
  const sequenceId = sequenceIdProp ?? sequenceIdParam;
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const theme = useTheme();
  const isMobile = useTimelineIsMobile();
  const { mode: editorMode, setMode: storeEditorMode } = useTimelineEditorMode();
  const setEditorMode = useCallback(
    (mode: typeof editorMode) => {
      if (mode !== editorMode) noteEditorModeSet("timeline", mode);
      storeEditorMode(mode);
    },
    [editorMode, storeEditorMode]
  );
  const {
    layout: workspaceLayout,
    sizes: fixedPaneSizes,
    setLayout: setWorkspaceLayout,
    setPaneSize: setFixedPaneSize,
    resetPaneSizes
  } = useTimelineFixedLayout();
  const dawMode = useTimelineLayoutStore((s) => s.dawMode);
  const setDawMode = useTimelineLayoutStore((s) => s.setDawMode);

  /**
   * Effective layout for the unified shell (T1):
   * - `custom` mounts freeform `<DockCanvas>`.
   * - `dawMode` (from Layout -> Audio or Alt+M) shows the fixed Audio layout.
   * - Otherwise the active fixed preset (`simple` | `edit` | `script`).
   */
  const effectiveLayout: TimelineWorkspaceLayout =
    workspaceLayout === "custom"
      ? "custom"
      : dawMode
        ? "audio"
        : workspaceLayout === "audio"
          ? "edit"
          : workspaceLayout;

  const simpleMode = effectiveLayout === "simple";
  /** Only Custom (dockable) on desktop mounts `<DockCanvas>`. */
  const useCustomDock = !isMobile && effectiveLayout === "custom";

  const selectLayout = useCallback(
    (next: TimelineWorkspaceLayout) => {
      setWorkspaceLayout(next);
      if (next === "simple") {
        setEditorMode("simple");
        setDawMode(false);
        return;
      }
      setEditorMode("expert");
      setDawMode(next === "audio");
    },
    [setDawMode, setEditorMode, setWorkspaceLayout]
  );

  // Fixed-shell right pane (T2/T3): closed by default; selecting a clip opens
  // it on Inspector, and the labeled Assistant button toggles Assistant.
  const [rightPaneOpen, setRightPaneOpen] = useState(false);
  const [rightPaneTab, setRightPaneTab] =
    useState<TimelineRightPaneTab>("inspector");
  const autoOpenedInspectorRef = useRef(false);

  // Fixed-shell left pane (T2): closed unless Script layout or explicitly opened
  // when a script or storyboard is linked.
  const [leftPaneOpen, setLeftPaneOpen] = useState(
    () => effectiveLayout === "script"
  );
  const [leftPaneTab, setLeftPaneTab] = useState<"script" | "storyboard">(
    "script"
  );
  useEffect(() => {
    if (effectiveLayout === "script") {
      setLeftPaneOpen(true);
    } else if (effectiveLayout !== "custom") {
      setLeftPaneOpen(false);
    }
  }, [effectiveLayout]);

  const [versionHistoryOpen, setVersionHistoryOpen] = useState(false);
  const [shortcutsTrigger, setShortcutsTrigger] = useState(0);
  const openVersionHistory = useCallback(() => setVersionHistoryOpen(true), []);
  const closeVersionHistory = useCallback(() => setVersionHistoryOpen(false), []);
  const openShortcuts = useCallback(
    () => setShortcutsTrigger((count) => count + 1),
    []
  );

  const [generateOpen, setGenerateOpen] = useState(false);
  const openGenerate = useCallback(() => setGenerateOpen(true), []);
  const closeGenerate = useCallback(() => setGenerateOpen(false), []);

  // Phone panel sheet (Inspector / Assistant / History / Script).
  const [panelSheetOpen, setPanelSheetOpen] = useState(false);
  const { panelTab, setPanelTab, confirmDialog: codeTabConfirmDialog } =
    useGuardedPanelTab();
  const panelTabRequest = useTimelineUIStore((s) => s.panelTabRequest);
  useEffect(() => {
    if (isMobile && panelTab === "instrument") setPanelSheetOpen(true);
  }, [isMobile, panelTab]);
  const openPanelSheet = useCallback(() => setPanelSheetOpen(true), []);
  const closePanelSheet = useCallback(() => setPanelSheetOpen(false), []);
  const selectedClipCount = useTimelineUIStore((s) => s.selectedClipIds.size);
  const hasSelection = selectedClipCount > 0;
  const pianoRollOpen = useTimelineUIStore((s) => s.pianoRollClipId !== null);
  const pianoRollFullScreen = isMobile && pianoRollOpen;

  // T2/T3: Selecting a clip opens the right pane on Inspector; clearing the
  // selection closes it again if it was auto-opened so no empty pane lingers.
  const prevSelectionCountRef = useRef(selectedClipCount);
  useEffect(() => {
    const prev = prevSelectionCountRef.current;
    prevSelectionCountRef.current = selectedClipCount;
    if (isMobile || useCustomDock) return;
    if (prev === 0 && selectedClipCount > 0) {
      if (!rightPaneOpen) {
        setRightPaneTab("inspector");
        setRightPaneOpen(true);
        autoOpenedInspectorRef.current = true;
      }
    } else if (prev > 0 && selectedClipCount === 0) {
      if (
        rightPaneOpen &&
        rightPaneTab === "inspector" &&
        autoOpenedInspectorRef.current
      ) {
        setRightPaneOpen(false);
        autoOpenedInspectorRef.current = false;
      }
    }
  }, [isMobile, rightPaneOpen, rightPaneTab, selectedClipCount, useCustomDock]);

  const closeRightPane = useCallback(() => {
    setRightPaneOpen(false);
    autoOpenedInspectorRef.current = false;
  }, []);

  // The document bar's Code item — shown only when this timeline embeds authoring
  // code, opens the Code panel (Custom dock on desktop, sheet on phone).
  const hasCode = useTimelineHasCode(sequenceId);
  const hasScript = useHasScript();
  const linkedScriptId = useLinkedScriptId(sequenceId ?? null);
  const linkedBoardIds = useLinkedBoardIds();
  const hasLinkedScript = hasScript || !!linkedScriptId;
  const hasLinkedStoryboard = linkedBoardIds.length > 0;
  const hasScriptOrBoard = hasLinkedScript || hasLinkedStoryboard;
  const { hasMidiTrack, hasSourceAsset, hasShotClip } = useContextualPanelFlags();

  const resolvedRightPaneTab: TimelineRightPaneTab =
    hideAssistant && rightPaneTab === "assistant"
      ? "inspector"
      : rightPaneTab === "instruments" &&
          !(effectiveLayout === "audio" && hasMidiTrack)
        ? "inspector"
        : rightPaneTab;

  useEffect(() => {
    if (hideAssistant && rightPaneTab === "assistant") {
      setRightPaneOpen(false);
      setRightPaneTab("inspector");
    }
  }, [hideAssistant, rightPaneTab]);

  const resolvedLeftPaneTab: "script" | "storyboard" =
    leftPaneTab === "script" && !hasLinkedScript && hasLinkedStoryboard
      ? "storyboard"
      : leftPaneTab === "storyboard" && !hasLinkedStoryboard && hasLinkedScript
        ? "script"
        : leftPaneTab;

  // Desktop dock (mounted ONLY in Custom dockable mode) ───────────────────
  const dockStore = useTimelineDockLayoutStore();
  const dockLayout = useStore(dockStore, (state) => state.layout);
  const dockHidden = dockLayout.hidden;
  const dockAssistantVisible =
    !hideAssistant &&
    !dockHidden.includes("assistant") &&
    Object.values(dockLayout.regions).some((groups) =>
      groups.some((group) => group.activePanelId === "assistant")
    );
  const assistantVisible = hideAssistant
    ? false
    : useCustomDock
      ? dockAssistantVisible
      : rightPaneOpen && resolvedRightPaneTab === "assistant";

  const toggleAssistant = useCallback(() => {
    if (hideAssistant) {
      return;
    }
    if (useCustomDock) {
      const state = dockStore.getState();
      if (dockAssistantVisible) {
        state.dispatch({ type: "hide", panelId: "assistant" });
      } else {
        state.revealPanel("assistant");
      }
      return;
    }
    autoOpenedInspectorRef.current = false;
    if (rightPaneOpen && resolvedRightPaneTab === "assistant") {
      setRightPaneOpen(false);
    } else {
      setRightPaneTab("assistant");
      setRightPaneOpen(true);
    }
  }, [
    dockAssistantVisible,
    dockStore,
    hideAssistant,
    resolvedRightPaneTab,
    rightPaneOpen,
    useCustomDock
  ]);
  const dockRoot = useRef<HTMLDivElement>(null);
  const lastDockGroup = useRef<string | null>(null);
  const dockMaximize = useRef<DockMaximizeController | null>(null);
  const uiStoreApi = useTimelineUIStoreApi();
  const availablePanels = useRef<ReadonlySet<string>>(new Set());

  // Register the ui_timeline_* agent tools against this instance, addressable
  // by sequence id whether or not this editor is the focused surface.
  useTimelineAgentBridge(sequenceId ?? null);
  useTimelineMenuCommands();
  // Clips generated while this sequence was closed still land on it (§ 8.4).
  useReattachSequenceJobs(sequenceId ?? null);

  // Data fetching ─────────────────────────────────────────────────────────
  const { data: sequence, isLoading, isError, refetch } =
    useTimeline(sequenceId);

  const store = useTimelineStoreApi();

  // In the desktop app's cloud window, keep unsent edits as local drafts.
  useCloudWindowTimelineDrafts();

  // Imperative save for the Save button (forces an immediate PATCH).
  const { save: handleSave, isSaving } = useTimelineSave();

  // Land on the clip a cross-document link asked for, once it has loaded.
  useTimelineClipFocus(sequenceId);

  // Reconcile clips against current workflow state on mount.
  useWorkflowFreshnessCheck(sequenceId ?? null);
  useTimelineGenerationSubscriptions();

  // Zoom and generation counts moved to `TimelineStatusBar` (below): both
  // change at high frequency (per zoom tick / per progress message) and
  // previously re-rendered this whole shell via subscriptions hosted here.

  // Offline video export (frame-by-frame, 1:1 with the live preview).
  const {
    exportVideo,
    saveAsAsset,
    cancel: cancelExport,
    clearError: clearExportError,
    isExporting,
    progress: exportProgress,
    error: exportError
  } = useTimelineExport();
  // The export dialog picks a container first: MP4, WebM, or a zip of PNGs.
  const [exportChoiceOpen, setExportChoiceOpen] = useState(false);
  const handleExportVideo = useCallback(() => setExportChoiceOpen(true), []);
  const handleCloseExportChoice = useCallback(
    () => setExportChoiceOpen(false),
    []
  );
  const handleStartExport = useCallback(
    (choice: ExportVideoChoice) => {
      void exportVideo(sequence?.name, choice);
    },
    [exportVideo, sequence?.name]
  );

  // Server-packed archives: the whole project, a Premiere Pro XML or an
  // FCPXML with its media, or the media alone. Each saves the visible document first.
  const [exportingArchive, setExportingArchive] = useState<
    "bundle" | "premiere" | "fcpxml" | "media" | null
  >(null);
  const exportArchive = useCallback(
    async (kind: "bundle" | "premiere" | "fcpxml" | "media") => {
      if (!sequenceId) return;
      setExportingArchive(kind);
      const notify = useNotificationStore.getState().addNotification;
      try {
        const saveResult = await store.sync.save?.(sequenceId);
        if (!saveResult) {
          throw new Error(t("i18n-next25.timeline.export.saveBeforeExportFailed", { error: "Timeline autosave is not ready." }));
        }
        if (!saveResult.ok) {
          throw new Error(t("i18n-next25.timeline.export.saveBeforeExportFailed", { error: saveResult.error }));
        }
        const name = sequence?.name || "timeline";
        if (kind === "bundle") {
          await exportTimelineZip(sequenceId, name);
          return;
        }
        if (kind === "media") {
          const missing = await exportTimelineMedia(sequenceId, name);
          if (missing) {
            notify({
              type: "warning",
              dismissable: true,
              content: t("i18n-next25.timeline.export.mediaMissing", { count: missing })
            });
          }
          return;
        }
        const warnings =
          kind === "fcpxml"
            ? await exportTimelineFcpxml(sequenceId, name)
            : await exportTimelinePremiere(sequenceId, name);
        if (warnings) {
          notify({
            type: "warning",
            dismissable: true,
            content:
              kind === "fcpxml"
                ? t("i18n-next25.timeline.export.fcpxmlWarnings", { count: warnings })
                : t("i18n-next25.timeline.export.premiereWarnings", { count: warnings })
          });
        }
      } catch (error) {
        notify({
          type: "error",
          alert: true,
          dismissable: true,
          content: `${t(`i18n-next25.timeline.export.label.${kind}`)} ${t("i18n-next25.timeline.export.failed")}: ${error instanceof Error ? error.message : String(error)}`
        });
      } finally {
        setExportingArchive(null);
      }
    },
    [store, sequenceId, sequence?.name, t]
  );
  const handleExportBundle = useCallback(
    () => void exportArchive("bundle"),
    [exportArchive]
  );
  const handleExportPremiere = useCallback(
    () => void exportArchive("premiere"),
    [exportArchive]
  );
  const isExportingBundle = exportingArchive === "bundle";
  const isExportingPremiere = exportingArchive === "premiere";
  const handleExportFinalCut = useCallback(
    () => void exportArchive("fcpxml"),
    [exportArchive]
  );
  const isExportingFinalCut = exportingArchive === "fcpxml";
  const handleExportMedia = useCallback(
    () => void exportArchive("media"),
    [exportArchive]
  );
  const isExportingMedia = exportingArchive === "media";

  // "Save as asset" — anchor the folder chooser to the document bar's ⋮ button, then
  // render the timeline into a new asset in the chosen folder.
  const [saveAssetAnchor, setSaveAssetAnchor] = useState<HTMLElement | null>(
    null
  );
  const handleSaveToAssets = useCallback(
    (anchorEl: HTMLElement) => setSaveAssetAnchor(anchorEl),
    []
  );

  // Project settings dialog (canvas size + fps) ────────────────────────────
  const [settingsOpen, setSettingsOpen] = useState(false);
  const handleOpenSettings = useCallback(() => setSettingsOpen(true), []);
  const handleCloseSettings = useCallback(() => setSettingsOpen(false), []);
  const [adaptFormatOpen, setAdaptFormatOpen] = useState(false);
  const handleOpenAdaptFormat = useCallback(() => setAdaptFormatOpen(true), []);
  const handleCloseAdaptFormat = useCallback(() => setAdaptFormatOpen(false), []);
  const mediaTracks = useTimelineStore((state) => state.mediaTracks);

  // Fixed-shell tracks height (T9): auto-fits ~55% of editor height (capping
  // preview at ~45% so >=4 tracks stay visible at 1280x720) until the user
  // manually drags the hairline divider, which persists per preset.
  const editorColumnRef = useRef<HTMLDivElement>(null);
  const [columnHeight, setColumnHeight] = useState(0);
  const [dragTracksHeight, setDragTracksHeight] = useState<number | null>(null);
  useEffect(() => {
    const column = editorColumnRef.current;
    if (!column) return;
    const update = () => {
      const next = column.clientHeight;
      if (next > 0) setColumnHeight(next);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(column);
    return () => observer.disconnect();
  }, [useCustomDock]);

  const dividerHeightPx = isMobile ? TOUCH_HANDLE_HEIGHT_PX : HAIRLINE_DIVIDER_PX;
  const maxTracksHeight =
    columnHeight > 0
      ? Math.max(
          MIN_TRACKS_HEIGHT_PX,
          Math.min(
            MAX_TRACKS_HEIGHT_PX,
            columnHeight - MIN_PREVIEW_HEIGHT_PX - dividerHeightPx
          )
        )
      : MAX_TRACKS_HEIGHT_PX;
  const autoTracksHeight =
    columnHeight > 0
      ? Math.min(
          maxTracksHeight,
          Math.max(
            MIN_TRACKS_HEIGHT_PX,
            Math.round(columnHeight * AUTO_TRACKS_HEIGHT_RATIO)
          )
        )
      : DEFAULT_TRACKS_HEIGHT_PX;
  const baseTracksHeight =
    dragTracksHeight ?? fixedPaneSizes.tracksHeightPx ?? autoTracksHeight;
  const effectiveTracksHeight = Math.min(baseTracksHeight, maxTracksHeight);

  const commitTracksHeight = useCallback(
    (height: number) => {
      setDragTracksHeight(null);
      setFixedPaneSize({ tracksHeightPx: clampTracksHeight(height) });
    },
    [setFixedPaneSize]
  );
  const expandedInstrumentTrackId = useTimelineUIStore(
    (s) => s.expandedInstrumentTrackId
  );
  useEffect(() => {
    if (expandedInstrumentTrackId && !pianoRollOpen) {
      setDragTracksHeight((height) => Math.max(height ?? effectiveTracksHeight, 420));
    }
  }, [expandedInstrumentTrackId, pianoRollOpen, effectiveTracksHeight]);
  useEffect(() => {
    if (pianoRollOpen) {
      setDragTracksHeight((height) =>
        Math.min(height ?? effectiveTracksHeight, DEFAULT_TRACKS_HEIGHT_PX)
      );
    }
  }, [pianoRollOpen, effectiveTracksHeight]);
  const isDraggingRef = useRef(false);
  const latestHeightRef = useRef(effectiveTracksHeight);
  latestHeightRef.current = effectiveTracksHeight;
  const pendingHeightRef = useRef<number | null>(null);
  const resizeRafIdRef = useRef<number | null>(null);

  const cancelPendingFlush = useCallback(() => {
    if (resizeRafIdRef.current !== null) {
      cancelAnimationFrame(resizeRafIdRef.current);
      resizeRafIdRef.current = null;
    }
  }, []);

  const handleTracksResize = useCallback(
    (delta: number) => {
      const next = clampTracksHeight(
        (pendingHeightRef.current ?? latestHeightRef.current) + delta
      );
      if (!isDraggingRef.current) {
        commitTracksHeight(next);
        return;
      }
      pendingHeightRef.current = next;
      if (resizeRafIdRef.current === null) {
        resizeRafIdRef.current = requestAnimationFrame(() => {
          resizeRafIdRef.current = null;
          if (pendingHeightRef.current !== null) {
            setDragTracksHeight(pendingHeightRef.current);
          }
        });
      }
    },
    [commitTracksHeight]
  );

  const handleTracksResizeStart = useCallback(() => {
    isDraggingRef.current = true;
    pendingHeightRef.current = null;
    document.body.style.userSelect = "none";
  }, []);

  const handleTracksResizeEnd = useCallback(() => {
    cancelPendingFlush();
    if (pendingHeightRef.current !== null) {
      commitTracksHeight(pendingHeightRef.current);
      pendingHeightRef.current = null;
    }
    isDraggingRef.current = false;
    document.body.style.userSelect = "";
  }, [cancelPendingFlush, commitTracksHeight]);

  useEffect(
    () => () => {
      cancelPendingFlush();
      document.body.style.userSelect = "";
    },
    [cancelPendingFlush]
  );

  useEffect(() => {
    void ensureBundledFontsLoaded();
  }, []);

  /** Double-click the horizontal divider to restore the auto 45%/55% split. */
  const handleResetTracksHeight = useCallback(() => {
    setDragTracksHeight(null);
    setFixedPaneSize({ tracksHeightPx: null });
  }, [setFixedPaneSize]);

  const handleLeftPaneResize = useCallback(
    (delta: number) => {
      setFixedPaneSize({
        leftWidthPx: clampLeftPaneWidth(fixedPaneSizes.leftWidthPx + delta)
      });
    },
    [fixedPaneSizes.leftWidthPx, setFixedPaneSize]
  );

  const handleRightPaneResize = useCallback(
    (delta: number) => {
      setFixedPaneSize({
        rightWidthPx: clampRightPaneWidth(fixedPaneSizes.rightWidthPx + delta)
      });
    },
    [fixedPaneSizes.rightWidthPx, setFixedPaneSize]
  );

  /** Query finished without a usable row (disabled id, error, or empty). */
  const sequenceUnavailable = !isLoading && (isError || !sequence);
  /** Loading and error states keep the video layout, which shows them. */
  const dawActive = dawMode && !isLoading && !sequenceUnavailable;

  const { data: userTimelines } = useTimelines(undefined, {
    enabled: sequenceUnavailable
  });

  const createTimeline = useCreateTimeline();

  const projectIdForNewSequence = useMemo(() => {
    const fromUrl = searchParams.get("projectId")?.trim();
    if (fromUrl) {
      return fromUrl;
    }
    const fromExisting = userTimelines?.[0]?.projectId;
    if (fromExisting) {
      return fromExisting;
    }
    return "default";
  }, [searchParams, userTimelines]);

  const handleRetrySequence = useCallback(() => {
    void refetch();
  }, [refetch]);

  const handleCreateNewSequence = useCallback(() => {
    createTimeline.reset();
    createTimeline.mutate(
      { name: t("i18n-next25.timeline.untitledSequence"), projectId: projectIdForNewSequence },
      {
        onSuccess: (created) => {
          const next = new URLSearchParams(searchParams);
          next.set("projectId", created.projectId);
          const qs = next.toString();
          navigate(qs ? `/timeline/${created.id}?${qs}` : `/timeline/${created.id}`, {
            replace: true
          });
        }
      }
    );
  }, [createTimeline, navigate, projectIdForNewSequence, searchParams, t]);

  const createErrorMessage =
    createTimeline.error != null
      ? createTimeline.error.message || t("i18n-next25.timeline.couldNotCreateSequence")
      : null;

  // The dock's panels. Contextual ones (Source, Shot, Instruments, Code, and
  // the Script when the sequence has none) get no view until they have
  // something to show, which hides them while their place in the layout stays.
  const dockRegistrations = useMemo(
    () => timelinePanelRegistrations(dawActive),
    [dawActive]
  );
  useEffect(() => {
    dockStore.getState().registerPanels(dockRegistrations);
  }, [dockStore, dockRegistrations, dockLayout]);
  const allDockViews: DockPanelView[] = [
    {
      id: "program",
      node: dawActive ? (
        <DawWorkspace
          onGenerate={openGenerate}
          renderFallbackInstrument={renderFallbackInstrument}
        />
      ) : (
        <PreviewRegion
          isLoading={isLoading}
          sequenceUnavailable={sequenceUnavailable}
          onRetryFetch={sequenceUnavailable ? handleRetrySequence : undefined}
          onCreateNewSequence={
            sequenceUnavailable ? handleCreateNewSequence : undefined
          }
          createSequencePending={createTimeline.isPending}
          createSequenceErrorMessage={createErrorMessage}
          fullWidth
        />
      )
    },
    { id: "source", node: <SourceViewerPanel />, visible: hasSourceAsset && !dawActive },
    {
      id: "tracks",
      node: (
        <TimelineTracksPanel
          onGenerate={sequenceUnavailable ? undefined : openGenerate}
          shortcutsTrigger={shortcutsTrigger}
        />
      ),
      visible: !dawActive
    },
    { id: "transcript", node: <TimelineScriptPanel />, visible: (hasScript || !!linkedScriptId) && !dawActive },
    { id: "storyboard", node: <TimelineStoryboardPanel />, visible: !dawActive },
    { id: "inspector", node: <TimelineInspector /> },
    { id: "effectControls", node: <TimelineEffectControlsPanel /> },
    { id: "motion", node: <TimelineMotionPanel /> },
    { id: "color", node: <TimelineColorPanel /> },
    { id: "shot", node: <TimelineShotPanel />, visible: hasShotClip },
    { id: "instruments", node: <TimelineInstrumentsPanel />, visible: hasMidiTrack },
    { id: "assistant", node: <TimelineAgentPanel />, visible: !hideAssistant },
    { id: "ai", node: <TimelineAiPanel /> },
    { id: "history", node: <TimelineVersionHistoryPanel sequenceId={sequenceId} /> },
    { id: "code", node: <CodePanel />, visible: hasCode }
  ];
  const dockViews = allDockViews.filter((view) => view.visible !== false);
  availablePanels.current = new Set(dockViews.map((view) => view.id));
  const dockPresentation = useDockPresentation({
    store: dockStore,
    layout: dockLayout,
    registry: dockRegistrations,
    availableIds: dockViews.map((view) => view.id),
    views: dockViews,
    root: dockRoot
  });
  const fixedController = useMemo<TimelineDockController>(
    () => ({
      openPanel(id) {
        if (
          id === "inspector" ||
          id === "effectControls" ||
          id === "motion" ||
          id === "color" ||
          id === "ai" ||
          id === "shot"
        ) {
          autoOpenedInspectorRef.current = false;
          setRightPaneTab("inspector");
          setRightPaneOpen(true);
          return true;
        }
        if (id === "assistant") {
          if (hideAssistant) {
            return false;
          }
          autoOpenedInspectorRef.current = false;
          setRightPaneTab("assistant");
          setRightPaneOpen(true);
          return true;
        }
        if (id === "instruments") {
          if (effectiveLayout === "audio" && hasMidiTrack) {
            autoOpenedInspectorRef.current = false;
            setRightPaneTab("instruments");
            setRightPaneOpen(true);
            return true;
          }
          return false;
        }
        if (id === "history") {
          setVersionHistoryOpen(true);
          return true;
        }
        if (id === "transcript") {
          if (!hasLinkedScript) return false;
          setLeftPaneTab("script");
          setLeftPaneOpen(true);
          return true;
        }
        if (id === "storyboard") {
          if (!hasLinkedStoryboard) return false;
          setLeftPaneTab("storyboard");
          setLeftPaneOpen(true);
          return true;
        }
        if (id === "code") {
          if (!hasCode) return false;
          selectLayout("custom");
          dockStore.getState().revealPanel("code");
          return true;
        }
        return false;
      },
      toggleMaximize() {
        // Fixed layouts have no floating/maximizable dock groups.
      },
      resetWorkspace() {
        resetPaneSizes();
      },
      switchWorkspace(index) {
        if (index === 0) {
          selectLayout("edit");
        } else if (index === 1 && hasScriptOrBoard) {
          selectLayout("script");
        } else if (index === 2) {
          if (hideAssistant) {
            return;
          }
          autoOpenedInspectorRef.current = false;
          setRightPaneTab("assistant");
          setRightPaneOpen(true);
        } else if (index === 3) {
          setRightPaneOpen(false);
          setLeftPaneOpen(false);
        }
      },
      toggleProgramFullscreen() {
        uiStoreApi.getState().requestPreviewFullscreen();
      },
      cyclePanel() {
        return false;
      }
    }),
    [
      dockStore,
      effectiveLayout,
      hasCode,
      hasLinkedScript,
      hasLinkedStoryboard,
      hasMidiTrack,
      hasScriptOrBoard,
      hideAssistant,
      resetPaneSizes,
      selectLayout,
      uiStoreApi
    ]
  );

  const dock = useMemo<TimelineDockController | null>(() => {
    if (isMobile) {
      return null;
    }
    if (!useCustomDock) {
      return fixedController;
    }
    const base = createTimelineDockController({
      store: dockStore,
      isAvailable: (id) => availablePanels.current.has(id),
      focusedGroupId: () =>
        findFocusedDockGroup(dockRoot.current, lastDockGroup.current),
      focusPanel: (id) => focusDockPanel(dockRoot.current, id),
      maximize: () => dockMaximize.current,
      requestProgramFullscreen: () =>
        uiStoreApi.getState().requestPreviewFullscreen(),
      notify: (message) =>
        useNotificationStore.getState().addNotification({
          type: "info",
          dismissable: true,
          content: message
        })
    });
    if (!hideAssistant) {
      return base;
    }
    return {
      ...base,
      openPanel(id, options) {
        if (id === "assistant") {
          return false;
        }
        return base.openPanel(id, options);
      },
      switchWorkspace(index) {
        if (index === 2) {
          return;
        }
        base.switchWorkspace(index);
      }
    };
  }, [dockStore, fixedController, hideAssistant, isMobile, uiStoreApi, useCustomDock]);
  useTimelineDockCommands(useCustomDock ? dock : null, dockStore, {
    hideAssistant
  });

  // Something asked for a panel (a double-click on a clip, Match Frame, an
  // instrument track's keyboard): open the panel that goes with it.
  const handledPanelRequest = useRef(panelTabRequest);
  useEffect(() => {
    if (handledPanelRequest.current === panelTabRequest) {
      return;
    }
    handledPanelRequest.current = panelTabRequest;
    const id = PANEL_TAB_DOCK_ID[panelTab];
    if (hideAssistant && id === "assistant") {
      return;
    }
    if (useCustomDock) {
      if (dock && availablePanels.current.has(id)) {
        dock.openPanel(id);
      }
    } else if (!isMobile && dock) {
      dock.openPanel(id);
    }
  }, [dock, hideAssistant, isMobile, panelTab, panelTabRequest, useCustomDock]);

  const expandedInstrument = useTimelineUIStore((s) => s.expandedInstrumentTrackId);
  const pianoRollHeightPx = useTimelineUIStore((s) => s.pianoRollHeightPx);
  const storedBottom = useStore(dockStore, (state) => state.layout.sizes.bottom);
  const extraBottom = pianoRollOpen
    ? pianoRollHeightPx
    : expandedInstrument
      ? Math.max(0, EXPANDED_INSTRUMENT_BOTTOM_PX - storedBottom)
      : 0;

  const handleOpenCode = useCallback(() => {
    if (isMobile) {
      setPanelTab("code");
      setPanelSheetOpen(true);
      return;
    }
    if (!useCustomDock) {
      selectLayout("custom");
    }
    dockStore.getState().revealPanel("code");
  }, [dockStore, isMobile, selectLayout, setPanelTab, useCustomDock]);

  const dockPanelKey = dockViews.map((view) => view.id).join();
  const dockPanelIds = useMemo(() => dockPanelKey.split(","), [dockPanelKey]);
  const keyboardPreset = useSettingsStore(
    (s) => s.settings.timelineKeyboardPreset
  );
  const dawShortcut = formatActionShortcut(keyboardPreset, "toggleDawMode");

  const workspaceMenu = useMemo(
    () =>
      isMobile ? undefined : (
        <TimelineLayoutMenu
          activeLayout={effectiveLayout}
          hasScriptOrBoard={hasScriptOrBoard}
          dawShortcut={dawShortcut ?? undefined}
          dockStore={dockStore}
          dockPanels={dockRegistrations.filter((entry) =>
            dockPanelIds.includes(entry.id)
          )}
          onSelectLayout={selectLayout}
        />
      ),
    [
      dawShortcut,
      dockPanelIds,
      dockRegistrations,
      dockStore,
      effectiveLayout,
      hasScriptOrBoard,
      isMobile,
      selectLayout
    ]
  );

  // Cmd/Ctrl+S forces the autosave now, in the tab that is in front.
  useGlobalCombo(SAVE_COMBO, () => void handleSave(), {
    active: active && !sequenceUnavailable,
    allowInInputs: true
  });

  const documentBar = (
    <TimelineDocumentBar
      tab={tab}
      title={sequence?.name ?? ""}
      sequenceId={sequenceUnavailable ? undefined : sequenceId}
      isSaving={isSaving}
      showHistory={!sequenceUnavailable}
      workspaceMenu={workspaceMenu}
      dawMode={dawMode}
      onSetDawMode={sequenceUnavailable ? undefined : setDawMode}
      onToggleAssistant={
        hideAssistant || isMobile || sequenceUnavailable
          ? undefined
          : toggleAssistant
      }
      assistantVisible={assistantVisible}
      onOpenPanels={
        isMobile && !sequenceUnavailable ? openPanelSheet : undefined
      }
      panelsHasSelection={hasSelection}
      onExportVideo={sequenceUnavailable ? undefined : handleExportVideo}
      isExporting={isExporting}
      onOpenVersionHistory={
        sequenceUnavailable ? undefined : openVersionHistory
      }
      onOpenSettings={sequenceUnavailable ? undefined : handleOpenSettings}
      onOpenShortcuts={
        isMobile || sequenceUnavailable ? undefined : openShortcuts
      }
      onAdaptFormat={
        simpleMode || sequenceUnavailable ? undefined : handleOpenAdaptFormat
      }
      onSaveToAssets={
        simpleMode || sequenceUnavailable ? undefined : handleSaveToAssets
      }
      onExportBundle={
        simpleMode || sequenceUnavailable ? undefined : handleExportBundle
      }
      isExportingBundle={isExportingBundle}
      onExportPremiere={
        simpleMode || sequenceUnavailable ? undefined : handleExportPremiere
      }
      isExportingPremiere={isExportingPremiere}
      onExportFinalCut={
        simpleMode || sequenceUnavailable ? undefined : handleExportFinalCut
      }
      isExportingFinalCut={isExportingFinalCut}
      onExportMedia={
        simpleMode || sequenceUnavailable ? undefined : handleExportMedia
      }
      isExportingMedia={isExportingMedia}
      hasCode={!sequenceUnavailable && hasCode}
      onOpenCode={handleOpenCode}
    />
  );

  const rightPaneTabs = useMemo<TabItem[]>(() => {
    const items: TabItem[] = [
      {
        value: "inspector",
        label: t("batch2_27.panels.inspector", { defaultValue: "Inspector" }),
        icon: <TuneOutlinedIcon fontSize="small" />
      }
    ];
    if (effectiveLayout === "audio" && hasMidiTrack) {
      items.push({
        value: "instruments",
        label: t("batch2_27.panels.instruments", { defaultValue: "Instruments" }),
        icon: <PianoOutlinedIcon fontSize="small" />
      });
    }
    if (!hideAssistant) {
      items.push({
        value: "assistant",
        label: t("batch2_27.panels.assistant", { defaultValue: "Assistant" }),
        icon: <AutoAwesomeIcon fontSize="small" />
      });
    }
    return items;
  }, [effectiveLayout, hasMidiTrack, hideAssistant, t]);

  const leftPaneTabs = useMemo<TabItem[]>(() => {
    const items: TabItem[] = [];
    if (hasLinkedScript) {
      items.push({
        value: "script",
        label: t("batch2_27.panels.script", { defaultValue: "Script" }),
        icon: <SubtitlesOutlinedIcon fontSize="small" />
      });
    }
    if (hasLinkedStoryboard) {
      items.push({
        value: "storyboard",
        label: t("batch2_27.panels.storyboard", { defaultValue: "Storyboard" }),
        icon: <DashboardOutlinedIcon fontSize="small" />
      });
    }
    return items;
  }, [hasLinkedScript, hasLinkedStoryboard, t]);

  const showFixedLeftPane =
    !isMobile &&
    !useCustomDock &&
    !dawActive &&
    !sequenceUnavailable &&
    leftPaneOpen &&
    hasScriptOrBoard;
  const showFixedRightPane =
    !isMobile && !useCustomDock && !sequenceUnavailable && rightPaneOpen;

  // Export dialog action button — memoized so re-renders unrelated to export
  // state (e.g. the tracks-resize drag) don't allocate a fresh element that
  // would defeat Dialog's memo. A failed export closes from the title X.
  const hasExportError = exportError != null;
  const exportDialogActions = useMemo(
    () =>
      isExporting ? (
        <Button variant="text" color="inherit" onClick={cancelExport}>
          {t("i18n-next25.timeline.cancel")}
        </Button>
      ) : undefined,
    [isExporting, cancelExport, t]
  );

  // External writes that the dirty draft refused — offered per merge unit.
  const conflicts = useDocumentConflicts("timelinesequence", sequenceId ?? "");
  const conflictBanner = sequenceUnavailable ? null : conflicts.items.length > 0 && (
    <ConflictBanner
      conflicts={conflicts.items}
      onAccept={conflicts.accept}
      onDiscard={conflicts.discard}
      sx={{ mx: SPACING.md }}
    />
  );

  return (
    <FieldDensityContext.Provider value="compact">
    <TimelineDockContext.Provider value={dock}>
    <TimelineSimpleModeContext.Provider value={simpleMode}>
    <FlexColumn fullWidth fullHeight css={editorStyles(theme)}>
      {!embedded && documentBar}
      {conflictBanner}
      {linkedScriptId ? <LinkedScriptSync scriptId={linkedScriptId} /> : null}
      {/* The guided video flow's landing strip: progress, retries and next
       *  steps. Renders nothing on a sequence that never went through it. */}
      <VideoLandingStrip
        onExport={sequenceUnavailable ? undefined : handleExportVideo}
      />
      <SaveToFolderMenu
        anchorEl={saveAssetAnchor}
        open={!!saveAssetAnchor}
        onClose={() => setSaveAssetAnchor(null)}
        onSelectFolder={(folderId) => void saveAsAsset(folderId, sequence?.name)}
      />

      {!useCustomDock ? (
        <FlexRow
          fullWidth
          sx={{ flex: 1, minHeight: 0, overflow: "hidden" }}
          data-testid="timeline-fixed-shell"
        >
          {showFixedLeftPane && (
            <>
              <FlexColumn
                sx={{
                  width: fixedPaneSizes.leftWidthPx,
                  flexShrink: 0,
                  minHeight: 0,
                  overflow: "hidden",
                  bgcolor: "background.default"
                }}
                data-testid="timeline-left-pane"
              >
                <FlexRow
                  align="center"
                  justify="space-between"
                  sx={fixedPaneHeaderSx}
                >
                  {leftPaneTabs.length > 1 ? (
                    <TabGroup
                      tabs={leftPaneTabs}
                      value={resolvedLeftPaneTab}
                      onChange={(value) =>
                        setLeftPaneTab(value as "script" | "storyboard")
                      }
                      size="small"
                    />
                  ) : (
                    <Text size="small" weight={500}>
                      {leftPaneTabs[0]?.label}
                    </Text>
                  )}
                  <ToolbarIconButton
                    icon={<CloseOutlinedIcon fontSize="small" />}
                    tooltip={t("timelineRedesign.layout.closePanel", {
                      defaultValue: "Close panel"
                    })}
                    aria-label={t("timelineRedesign.layout.closePanel", {
                      defaultValue: "Close panel"
                    })}
                    size="small"
                    onClick={() => setLeftPaneOpen(false)}
                  />
                </FlexRow>
                <FlexColumn fullWidth sx={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
                  {resolvedLeftPaneTab === "storyboard" ? (
                    <TimelineStoryboardPanel />
                  ) : (
                    <TimelineScriptPanel />
                  )}
                </FlexColumn>
              </FlexColumn>
              <ResizeHandle
                orientation="vertical"
                value={fixedPaneSizes.leftWidthPx}
                min={MIN_LEFT_PANE_WIDTH_PX}
                max={MAX_LEFT_PANE_WIDTH_PX}
                thickness={SPACING.md}
                invisible
                keyboardStep={KEYBOARD_RESIZE_STEP_PX}
                ariaLabel={t("timelineRedesign.layout.resizeLeftPane", {
                  defaultValue: "Resize left panel"
                })}
                onResize={handleLeftPaneResize}
                sx={hairlineVerticalHandleSx}
              />
            </>
          )}

          <FlexColumn
            ref={editorColumnRef}
            sx={{ flex: 1, minWidth: 0, minHeight: 0, overflow: "hidden" }}
          >
            {dawActive ? (
              <DawWorkspace
                onGenerate={openGenerate}
                renderFallbackInstrument={renderFallbackInstrument}
              />
            ) : (
              <>
                <FlexRow
                  fullWidth
                  css={middleAreaStyles(theme)}
                  sx={{ flex: "1 1 0", minHeight: 0, overflow: "hidden" }}
                >
                  <PreviewRegion
                    isLoading={isLoading}
                    sequenceUnavailable={sequenceUnavailable}
                    onRetryFetch={
                      sequenceUnavailable ? handleRetrySequence : undefined
                    }
                    onCreateNewSequence={
                      sequenceUnavailable ? handleCreateNewSequence : undefined
                    }
                    createSequencePending={createTimeline.isPending}
                    createSequenceErrorMessage={createErrorMessage}
                    fullWidth
                  />
                  {hasSourceAsset && !isMobile && (
                    <FlexColumn
                      sx={{
                        flex: "1 1 40%",
                        minWidth: 0,
                        minHeight: 0,
                        borderLeft: 1,
                        borderColor: "divider",
                        overflow: "hidden"
                      }}
                    >
                      <SourceViewerPanel />
                    </FlexColumn>
                  )}
                </FlexRow>

                {!pianoRollFullScreen && (
                  <ResizeHandle
                    orientation="horizontal"
                    invert
                    value={effectiveTracksHeight}
                    min={MIN_TRACKS_HEIGHT_PX}
                    max={maxTracksHeight}
                    thickness={isMobile ? SPACING.xxl : SPACING.md}
                    invisible={!isMobile}
                    grip={isMobile}
                    keyboardStep={KEYBOARD_RESIZE_STEP_PX}
                    ariaLabel={t("i18n-next25.timeline.resizeTracksPanel")}
                    onResize={handleTracksResize}
                    onResizeStart={handleTracksResizeStart}
                    onResizeEnd={handleTracksResizeEnd}
                    onDoubleClick={handleResetTracksHeight}
                    sx={isMobile ? undefined : hairlineHorizontalHandleSx}
                  />
                )}

                {!pianoRollFullScreen && (
                  <TracksRegion
                    heightPx={effectiveTracksHeight}
                    onGenerate={sequenceUnavailable ? undefined : openGenerate}
                    shortcutsTrigger={shortcutsTrigger}
                  />
                )}

                <PianoRollPanel fullHeight={pianoRollFullScreen} />
              </>
            )}
          </FlexColumn>

          {showFixedRightPane && (
            <>
              <ResizeHandle
                orientation="vertical"
                invert
                value={fixedPaneSizes.rightWidthPx}
                min={MIN_RIGHT_PANE_WIDTH_PX}
                max={MAX_RIGHT_PANE_WIDTH_PX}
                thickness={SPACING.md}
                invisible
                keyboardStep={KEYBOARD_RESIZE_STEP_PX}
                ariaLabel={t("timelineRedesign.layout.resizeRightPane", {
                  defaultValue: "Resize right panel"
                })}
                onResize={handleRightPaneResize}
                sx={hairlineVerticalHandleSx}
              />
              <FlexColumn
                sx={{
                  width: fixedPaneSizes.rightWidthPx,
                  flexShrink: 0,
                  minHeight: 0,
                  overflow: "hidden",
                  bgcolor: "background.default"
                }}
                data-testid="timeline-right-pane"
              >
                <FlexRow
                  align="center"
                  justify="space-between"
                  sx={fixedPaneHeaderSx}
                >
                  <TabGroup
                    tabs={rightPaneTabs}
                    value={resolvedRightPaneTab}
                    onChange={(value) => {
                      autoOpenedInspectorRef.current = false;
                      setRightPaneTab(value as TimelineRightPaneTab);
                    }}
                    size="small"
                  />
                  <ToolbarIconButton
                    icon={<CloseOutlinedIcon fontSize="small" />}
                    tooltip={t("timelineRedesign.layout.closePanel", {
                      defaultValue: "Close panel"
                    })}
                    aria-label={t("timelineRedesign.layout.closePanel", {
                      defaultValue: "Close panel"
                    })}
                    size="small"
                    onClick={closeRightPane}
                  />
                </FlexRow>
                <FlexColumn fullWidth sx={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
                  {resolvedRightPaneTab === "inspector" ? (
                    <TimelineInspector consolidated />
                  ) : resolvedRightPaneTab === "instruments" ? (
                    <TimelineInstrumentsPanel />
                  ) : !hideAssistant ? (
                    <TimelineAgentPanel />
                  ) : null}
                </FlexColumn>
              </FlexColumn>
            </>
          )}
        </FlexRow>
      ) : (
        /* ── Custom (dockable) desktop layout ──────────────────────── */
        <FlexColumn
          ref={dockRoot}
          fullWidth
          sx={{ flex: 1, minHeight: 0, overflow: "hidden" }}
          onPointerDownCapture={(event) => {
            const group =
              event.target instanceof Element
                ? event.target.closest<HTMLElement>("[data-dock-group]")
                : null;
            if (group?.dataset.dockGroup) {
              lastDockGroup.current = group.dataset.dockGroup;
            }
          }}
        >
          <DockCanvas
            presentation={dockPresentation}
            store={dockStore}
            maximizeRef={dockMaximize}
            eagerPanels={EAGER_DOCK_PANELS}
            extraBottom={extraBottom}
          />
        </FlexColumn>
      )}

      {/* ── Phone panel sheet ─────────────────────────────────────── */}
      {isMobile && (
        <MobilePanelSheet
          open={panelSheetOpen}
          onClose={closePanelSheet}
          sequenceId={sequenceId}
          tab={panelTab}
          onTabChange={setPanelTab}
          hideAssistant={hideAssistant}
        />
      )}

      {/* ── Version history dialog (T2: moved from right dock to ⋮) ── */}
      <Dialog
        open={versionHistoryOpen}
        onClose={closeVersionHistory}
        title={t("timelineRedesign.layout.versionHistory", {
          defaultValue: "Version history"
        })}
        maxWidth="sm"
        fullWidth
      >
        <FlexColumn fullWidth sx={{ height: 420, maxHeight: "70vh", minHeight: 0 }}>
          <TimelineVersionHistoryPanel sequenceId={sequenceId} />
        </FlexColumn>
      </Dialog>

      {/* ── Storyboards the cut's shot clips come from ─────────────── */}
      <TimelineLinkedBoards />

      {/* ── Generate dialog ───────────────────────────────────────── */}
      <TimelineGenerateDialog open={generateOpen} onClose={closeGenerate} />

      {/* ── Unsaved Code tab confirm ──────────────────────────────── */}
      {codeTabConfirmDialog}

      {/* ── Project settings dialog (canvas size + fps) ───────────── */}
      <ProjectSettingsDialog
        open={settingsOpen}
        onClose={handleCloseSettings}
      />
      <AdaptFormatDialog
        open={adaptFormatOpen}
        onClose={handleCloseAdaptFormat}
        sequence={sequence}
        mediaTracks={mediaTracks}
      />

      {/* ── Export format choice ──────────────────────────────────── */}
      <ExportVideoDialog
        open={exportChoiceOpen}
        onClose={handleCloseExportChoice}
        onExport={handleStartExport}
      />

      {/* ── Export progress / error dialog ────────────────────────── */}
      <Dialog
        open={isExporting || hasExportError}
        onClose={isExporting ? undefined : clearExportError}
        title={hasExportError ? t("i18n-next25.timeline.export.failed") : t("i18n-next25.timeline.export.exportingVideo")}
        actions={exportDialogActions}
      >
        {exportError != null ? (
          <ErrorBanner
            report={{
              source: "operation-failure",
              summary: t("i18n-next25.timeline.export.timelineFailed"),
              errorText: exportError
            }}
          >
            {exportError}
          </ErrorBanner>
        ) : (
          <FlexColumn gap={SPACING.xs}>
            <ProgressBar
              value={Math.round((exportProgress?.ratio ?? 0) * 100)}
              progressVariant={
                exportProgress && exportProgress.totalFrames > 0
                  ? "determinate"
                  : "indeterminate"
              }
              label={exportPhaseLabel(exportProgress, t)}
            />
          </FlexColumn>
        )}
      </Dialog>

    </FlexColumn>
    </TimelineSimpleModeContext.Provider>
    </TimelineDockContext.Provider>
    </FieldDensityContext.Provider>
  );
});

TimelineEditorBody.displayName = "TimelineEditorBody";

/** Both the workspace and the standalone route mount the same editor root. */
export const TimelineEditor: React.FC<TimelineEditorProps> = ({ active = true, ...bodyProps }) => {
  const { sequenceId: routeId } = useParams<{ sequenceId: string }>();
  const documentId = bodyProps.sequenceId ?? routeId;
  const { data: sequence } = useTimeline(documentId);
  const host = useWebEditorHost();
  const utils = trpc.useUtils();
  const services = useMemo(() => ({
    ...createWebTimelineServices(host),
    cacheSequence: (value: NonNullable<typeof sequence>) =>
      utils.timeline.get.setData({ id: value.id }, value)
  }), [host, utils]);

  if (sequence && timelineColorSpaceError(sequence)) {
    return <UnsupportedTimeline sequence={sequence} />;
  }
  return (
    <PackagedTimelineEditor
      host={host}
      active={active}
      documentId={documentId ?? ""}
      sequence={sequence ?? null}
      services={services}
      slots={{
        layout: () => (
          <WebTimelineScope>
            <TimelineTranscriptProvider>
              <WebTimelineBindings>
                <TimelineEditorBody {...bodyProps} active={active} />
              </WebTimelineBindings>
            </TimelineTranscriptProvider>
          </WebTimelineScope>
        )
      }}
    />
  );
};

TimelineEditor.displayName = "TimelineEditor";

export default TimelineEditor;
