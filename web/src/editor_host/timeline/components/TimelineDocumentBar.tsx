/** The timeline's document bar: the first row of the timeline surface. */

import React, { memo, useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";

import {
  DocumentBar,
  EditorButton,
  EditorMenu,
  MenuItemPrimitive,
  SaveStatus,
  ToolbarIconButton,
  Tooltip,
  UndoRedoButtons
} from "../../../components/ui_primitives";
import type { SaveStatusValue } from "../../../components/ui_primitives";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import CodeIcon from "@mui/icons-material/Code";
import FileDownloadIcon from "@mui/icons-material/FileDownload";
import FolderZipOutlinedIcon from "@mui/icons-material/FolderZipOutlined";
import HistoryOutlinedIcon from "@mui/icons-material/HistoryOutlined";
import KeyboardOutlinedIcon from "@mui/icons-material/KeyboardOutlined";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import PermMediaOutlinedIcon from "@mui/icons-material/PermMediaOutlined";
import MovieCreationOutlinedIcon from "@mui/icons-material/MovieCreationOutlined";
import TuneOutlinedIcon from "@mui/icons-material/TuneOutlined";
import AspectRatioOutlinedIcon from "@mui/icons-material/AspectRatioOutlined";
import VideoLibraryOutlinedIcon from "@mui/icons-material/VideoLibraryOutlined";
import SubjectIcon from "@mui/icons-material/Subject";
import ViewSidebarOutlinedIcon from "@mui/icons-material/ViewSidebarOutlined";
import { useDocumentDraftStore } from "../../../stores/DocumentDraftStore";
import { useTimelineStoreApi } from "../TimelineStore";
import type { WorkspaceTab } from "../../../stores/WorkspaceTabsStore";
import WorkspaceDocumentBar from "../../../components/workspace/WorkspaceDocumentBar";
import type { TimelineEditorMode } from "../TimelineEditorMode";

export interface TimelineDocumentBarProps {
  /** The workspace tab. Without one (the Studio page) the bar shows `title`. */
  tab?: WorkspaceTab;
  title: string;
  /** The open sequence. Its autosave state drives `SaveStatus`. */
  sequenceId?: string;
  isSaving?: boolean;
  /** Undo and Redo of the timeline document. Off while it is unavailable. */
  showHistory?: boolean;
  /**
   * The Simple / Expert switch, and in Simple mode the format chips. Shown
   * first in the view slot.
   */
  modeControls?: React.ReactNode;
  /**
   * Simple or Expert. Without `modeControls` (phones, where the bar has no
   * room for the switch) the choice sits in the ⋮ menu.
   */
  editorMode?: TimelineEditorMode;
  onSetEditorMode?: (mode: TimelineEditorMode) => void;
  /** The Workspace menu (video or DAW, then the layouts). Omit on phones. */
  workspaceMenu?: React.ReactNode;
  /**
   * Video or DAW. Without a Workspace menu (phones) the choice sits in the
   * ⋮ menu instead.
   */
  dawMode?: boolean;
  onSetDawMode?: (dawMode: boolean) => void;
  /** Shows or hides the transcript. Omit when the timeline has no script. */
  onToggleTranscript?: () => void;
  transcriptVisible?: boolean;
  /** Shows or hides the right panel. Omit where there is none (phones). */
  onToggleSidePanel?: () => void;
  sidePanelVisible?: boolean;
  /** Shows or hides the assistant pane. Omit where there is none. */
  onToggleAssistant?: () => void;
  assistantVisible?: boolean;
  /** Phone panels bottom-sheet trigger (replaces BottomStatusBar's mobile button). */
  onOpenPanels?: () => void;
  panelsHasSelection?: boolean;
  onExportVideo?: () => void;
  isExporting?: boolean;
  onOpenVersionHistory?: () => void;
  onOpenSettings?: () => void;
  onOpenShortcuts?: () => void;
  onAdaptFormat?: () => void;
  onSaveToAssets?: (anchorEl: HTMLElement) => void;
  onExportBundle?: () => void;
  isExportingBundle?: boolean;
  /** Downloads a Premiere Pro XML with its media. */
  onExportPremiere?: () => void;
  isExportingPremiere?: boolean;
  /** Downloads an FCPXML for Final Cut Pro and DaVinci Resolve with its media. */
  onExportFinalCut?: () => void;
  isExportingFinalCut?: boolean;
  /** Downloads every media file the clips use. */
  onExportMedia?: () => void;
  isExportingMedia?: boolean;
  /** Opens the Code panel. Shown only when `hasCode`. */
  onOpenCode?: () => void;
  hasCode?: boolean;
}

/** Autosave state of one sequence in the shared save vocabulary. */
const useTimelineSaveStatus = (
  sequenceId: string | undefined,
  isSaving: boolean
): SaveStatusValue | null => {
  const key = sequenceId ? `timeline:${sequenceId}` : null;
  const autosaving = useDocumentDraftStore((s) =>
    key ? Boolean(s.savingTabs[key]) : false
  );
  const dirty = useDocumentDraftStore((s) =>
    key ? Boolean(s.dirtyTabs[key]) : false
  );
  if (!key) return null;
  if (isSaving || autosaving) return "saving";
  return dirty ? "dirty" : "saved";
};

/** Undo and Redo on the timeline document's live-aware history. */
const TimelineHistory = memo(function TimelineHistory() {
  const docStore = useTimelineStoreApi();
  const hasLiveHistory = useStore(
    docStore,
    (s) =>
      s.liveSession !== null &&
      !s.liveSession.isDisposed() &&
      s.sequenceId !== null &&
      s.liveSession.sequenceId === s.sequenceId
  );
  const liveCanUndo = useStore(docStore, (s) => s.liveHistory.undoDepth > 0);
  const liveCanRedo = useStore(docStore, (s) => s.liveHistory.redoDepth > 0);
  const temporalCanUndo = useStore(
    docStore.temporal,
    (s) => s.pastStates.length > 0
  );
  const temporalCanRedo = useStore(
    docStore.temporal,
    (s) => s.futureStates.length > 0
  );
  const canUndo = hasLiveHistory ? liveCanUndo : temporalCanUndo;
  const canRedo = hasLiveHistory ? liveCanRedo : temporalCanRedo;
  const undo = useCallback(() => docStore.getState().undo(), [docStore]);
  const redo = useCallback(() => docStore.getState().redo(), [docStore]);
  return (
    <UndoRedoButtons
      canUndo={canUndo}
      canRedo={canRedo}
      onUndo={undo}
      onRedo={redo}
    />
  );
});

export const TimelineDocumentBar: React.FC<TimelineDocumentBarProps> = memo(
  ({
    tab,
    title,
    sequenceId,
    isSaving = false,
    showHistory = true,
    modeControls,
    editorMode = "expert",
    onSetEditorMode,
    workspaceMenu,
    dawMode = false,
    onSetDawMode,
    onToggleTranscript,
    transcriptVisible = true,
    onToggleSidePanel,
    sidePanelVisible = true,
    onToggleAssistant,
    assistantVisible = false,
    onOpenPanels,
    panelsHasSelection = false,
    onExportVideo,
    isExporting = false,
    onOpenVersionHistory,
    onOpenSettings,
    onOpenShortcuts,
    onAdaptFormat,
    onSaveToAssets,
    onExportBundle,
    isExportingBundle = false,
    onExportPremiere,
    isExportingPremiere = false,
    onExportFinalCut,
    isExportingFinalCut = false,
    onExportMedia,
    isExportingMedia = false,
    onOpenCode,
    hasCode = false
  }) => {
    const { t } = useTranslation();
    const saveStatus = useTimelineSaveStatus(sequenceId, isSaving);
    const overflowButtonRef = useRef<HTMLButtonElement>(null);
    const [overflowAnchor, setOverflowAnchor] = useState<HTMLElement | null>(
      null
    );
    const closeOverflow = useCallback(() => setOverflowAnchor(null), []);
    const runFromMenu = useCallback(
      (action: () => void) => () => {
        closeOverflow();
        action();
      },
      [closeOverflow]
    );
    const showCode = hasCode && !!onOpenCode;
    const dawInMenu = !workspaceMenu && !!onSetDawMode;
    const modeInMenu = !modeControls && !workspaceMenu && !!onSetEditorMode;
    const hasOtherOverflowActions =
      dawInMenu ||
      !!onOpenVersionHistory ||
      !!onOpenSettings ||
      !!onOpenShortcuts ||
      !!onAdaptFormat ||
      !!onSaveToAssets ||
      !!onExportBundle ||
      !!onExportPremiere ||
      !!onExportFinalCut ||
      !!onExportMedia ||
      showCode;
    const hasOverflowActions = modeInMenu || hasOtherOverflowActions;

    const view =
      modeControls ||
      workspaceMenu ||
      onToggleTranscript ||
      onToggleSidePanel ||
      onToggleAssistant ||
      onOpenPanels ? (
        <>
          {modeControls}
          {workspaceMenu}
          {onToggleTranscript && (
            <ToolbarIconButton
              onClick={onToggleTranscript}
              tooltip={transcriptVisible ? t("i18n-next6.topBar.hideTranscript") : t("i18n-next6.topBar.showTranscript")}
              active={transcriptVisible}
            >
              <SubjectIcon />
            </ToolbarIconButton>
          )}
          {onToggleSidePanel && (
            <ToolbarIconButton
              onClick={onToggleSidePanel}
              tooltip={sidePanelVisible ? t("i18n-next6.topBar.hideSidePanel") : t("i18n-next6.topBar.showSidePanel")}
              active={sidePanelVisible}
            >
              <ViewSidebarOutlinedIcon />
            </ToolbarIconButton>
          )}
          {onToggleAssistant && (
            <Tooltip
              title={
                assistantVisible
                  ? t("i18n-next103.documentBar.hideAssistant")
                  : t("i18n-next103.documentBar.showAssistant")
              }
            >
              <EditorButton
                size="small"
                variant="text"
                startIcon={<AutoAwesomeIcon />}
                onClick={onToggleAssistant}
                aria-pressed={assistantVisible}
                data-testid="timeline-assistant-toggle"
                sx={{
                  color: assistantVisible ? "primary.main" : "text.secondary",
                  bgcolor: assistantVisible ? "action.selected" : "transparent",
                  "&:hover": {
                    color: assistantVisible ? "primary.main" : "text.primary",
                    bgcolor: assistantVisible ? "action.selected" : "action.hover"
                  }
                }}
              >
                {t("i18n-next103.documentBar.assistant", {
                  defaultValue: "Assistant"
                })}
              </EditorButton>
            </Tooltip>
          )}
          {onOpenPanels && (
            <ToolbarIconButton
              onClick={onOpenPanels}
              tooltip={t("i18n-next25.timeline.panels")}
              aria-label={t("i18n-next25.timeline.openPanels")}
              sx={{ color: panelsHasSelection ? "primary.main" : undefined }}
            >
              <TuneOutlinedIcon fontSize="small" />
            </ToolbarIconButton>
          )}
        </>
      ) : undefined;

    const actions =
      onExportVideo || hasOverflowActions ? (
        <>
          {onExportVideo && (
            <EditorButton
              variant="contained"
              density="normal"
              startIcon={<FileDownloadIcon />}
              loading={isExporting}
              onClick={onExportVideo}
            >
              {isExporting ? t("i18n-next6.topBar.exporting") : t("i18n-next6.topBar.export")}
            </EditorButton>
          )}
          {hasOverflowActions && (
            <>
              <ToolbarIconButton
                ref={overflowButtonRef}
                onClick={(event) => setOverflowAnchor(event.currentTarget)}
                tooltip={t("i18n-next6.topBar.moreTimelineActions")}
                aria-haspopup="menu"
                aria-expanded={!!overflowAnchor}
              >
                <MoreVertIcon />
              </ToolbarIconButton>
              <EditorMenu
                anchorEl={overflowAnchor}
                open={!!overflowAnchor}
                onClose={closeOverflow}
              >
                {/* A menu takes no Fragment children. */}
                {modeInMenu && onSetEditorMode && [
                  <MenuItemPrimitive
                    key="simple"
                    label={t("timelineSimpleMode.simple")}
                    checkable="radio"
                    checked={editorMode === "simple"}
                    onClick={runFromMenu(() => onSetEditorMode("simple"))}
                  />,
                  <MenuItemPrimitive
                    key="expert"
                    label={t("timelineSimpleMode.expert")}
                    checkable="radio"
                    checked={editorMode === "expert"}
                    dividerAfter={hasOtherOverflowActions}
                    onClick={runFromMenu(() => onSetEditorMode("expert"))}
                  />
                ]}
                {dawInMenu && onSetDawMode && [
                  <MenuItemPrimitive
                    key="video"
                    label={t("i18n-next6.topBar.videoEditing")}
                    checkable="radio"
                    checked={!dawMode}
                    onClick={runFromMenu(() => onSetDawMode(false))}
                  />,
                  <MenuItemPrimitive
                    key="daw"
                    label={t("i18n-next6.topBar.audioDaw")}
                    checkable="radio"
                    checked={dawMode}
                    dividerAfter
                    onClick={runFromMenu(() => onSetDawMode(true))}
                  />
                ]}
                {onOpenVersionHistory && (
                  <MenuItemPrimitive
                    icon={<HistoryOutlinedIcon fontSize="small" />}
                    label={t("timelineRedesign.layout.versionHistory", {
                      defaultValue: "Version history"
                    })}
                    onClick={runFromMenu(onOpenVersionHistory)}
                  />
                )}
                {onOpenSettings && (
                  <MenuItemPrimitive
                    icon={<TuneOutlinedIcon fontSize="small" />}
                    label={t("i18n-next6.topBar.projectSettings")}
                    onClick={runFromMenu(onOpenSettings)}
                  />
                )}
                {onOpenShortcuts && (
                  <MenuItemPrimitive
                    icon={<KeyboardOutlinedIcon fontSize="small" />}
                    label={t("i18n-next73.tracks.keyboardShortcuts")}
                    shortcut="?"
                    onClick={runFromMenu(onOpenShortcuts)}
                  />
                )}
                {onAdaptFormat && (
                  <MenuItemPrimitive
                    icon={<AspectRatioOutlinedIcon fontSize="small" />}
                    label={t("i18n-next6.topBar.adaptFormat")}
                    onClick={runFromMenu(onAdaptFormat)}
                  />
                )}
                {onSaveToAssets && (
                  <MenuItemPrimitive
                    icon={<VideoLibraryOutlinedIcon fontSize="small" />}
                    label={t("i18n-next6.topBar.saveAsAsset")}
                    disabled={isExporting}
                    onClick={runFromMenu(() => {
                      const anchor = overflowButtonRef.current;
                      if (anchor) onSaveToAssets(anchor);
                    })}
                  />
                )}
                {onExportBundle && (
                  <MenuItemPrimitive
                    icon={<FolderZipOutlinedIcon fontSize="small" />}
                    label={
                      isExportingBundle ? t("i18n-next6.topBar.exporting") : t("i18n-next6.topBar.exportProjectZip")
                    }
                    disabled={isExportingBundle}
                    onClick={runFromMenu(onExportBundle)}
                  />
                )}
                {onExportPremiere && (
                  <MenuItemPrimitive
                    icon={<MovieCreationOutlinedIcon fontSize="small" />}
                    label={
                      isExportingPremiere
                        ? t("i18n-next6.topBar.exportingForPremiere")
                        : t("i18n-next6.topBar.exportForPremiere")
                    }
                    disabled={isExportingPremiere}
                    onClick={runFromMenu(onExportPremiere)}
                  />
                )}
                {onExportFinalCut && (
                  <MenuItemPrimitive
                    icon={<MovieCreationOutlinedIcon fontSize="small" />}
                    label={
                      isExportingFinalCut
                        ? t("i18n-next6.topBar.exportingForFinalCut")
                        : t("i18n-next6.topBar.exportForFinalCut")
                    }
                    disabled={isExportingFinalCut}
                    onClick={runFromMenu(onExportFinalCut)}
                  />
                )}
                {onExportMedia && (
                  <MenuItemPrimitive
                    icon={<PermMediaOutlinedIcon fontSize="small" />}
                    label={
                      isExportingMedia ? t("i18n-next6.topBar.exportingMedia") : t("i18n-next6.topBar.exportMediaZip")
                    }
                    disabled={isExportingMedia}
                    onClick={runFromMenu(onExportMedia)}
                  />
                )}
                {showCode && onOpenCode && (
                  <MenuItemPrimitive
                    dividerBefore
                    icon={<CodeIcon fontSize="small" />}
                    label={t("i18n-next6.topBar.code")}
                    onClick={runFromMenu(onOpenCode)}
                  />
                )}
              </EditorMenu>
            </>
          )}
        </>
      ) : undefined;

    const slots = {
      status: saveStatus ? <SaveStatus state={saveStatus} /> : undefined,
      history: showHistory ? <TimelineHistory /> : undefined,
      view,
      actions
    };

    return tab ? (
      <WorkspaceDocumentBar tab={tab} {...slots} />
    ) : (
      <DocumentBar title={title} {...slots} />
    );
  }
);

TimelineDocumentBar.displayName = "TimelineDocumentBar";

export default TimelineDocumentBar;
