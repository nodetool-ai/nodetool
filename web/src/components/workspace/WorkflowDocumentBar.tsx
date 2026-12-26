/**
 * The document bar of a workflow tab's canvas: save status, Undo/Redo over
 * the graph history, the Graph/Chain switch, the chat, mini map and inspector
 * toggles,
 * and ⋮ with the app and the exports. Run stays in the floating dock beside
 * the composer that starts a run.
 */

import { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMediaQuery } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { useShallow } from "zustand/react/shallow";
import BoltIcon from "@mui/icons-material/Bolt";
import DownloadIcon from "@mui/icons-material/Download";
import LinearScaleIcon from "@mui/icons-material/LinearScale";
import AccountTreeIcon from "@mui/icons-material/AccountTree";
import DashboardCustomizeOutlinedIcon from "@mui/icons-material/DashboardCustomizeOutlined";
import DataObjectOutlinedIcon from "@mui/icons-material/DataObjectOutlined";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";
import TerminalIcon from "@mui/icons-material/Terminal";
import TuneOutlinedIcon from "@mui/icons-material/TuneOutlined";
import HistoryIcon from "@mui/icons-material/History";

import { useNodes, useTemporalNodes } from "../../contexts/NodeContext";
import { useWorkflowManager } from "../../contexts/WorkflowManagerContext";
import { useWorkflowDirty } from "../../hooks/useWorkflowDirty";
import { useWorkflowApp } from "../../hooks/useWorkflowApp";
import { useWorkflowScriptExport } from "../../hooks/useWorkflowScriptExport";
import { useCanvasConversation } from "../../hooks/useCanvasConversation";
import { useSettingsStore } from "../../stores/SettingsStore";
import { usePanelStore } from "../../stores/PanelStore";
import { useRightPanelStore } from "../../stores/RightPanelStore";
import { useBottomPanelStore } from "../../stores/BottomPanelStore";
import useCanvasChatDockStore from "../../stores/CanvasChatDockStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import type { WorkspaceTab } from "../../stores/WorkspaceTabsStore";
import { effectiveLeftDrawerWidth } from "../../config/constants";
import {
  AssistantToggle,
  Box,
  MenuItemPrimitive,
  ModeSwitch,
  MOTION,
  PanelHeader,
  Popover,
  reducedMotion,
  SaveStatus,
  SPACING,
  ToolbarIconButton,
  UndoRedoButtons
} from "../ui_primitives";
import type { SaveStatusValue } from "../ui_primitives";
import WorkflowForm from "../workflows/WorkflowForm";
import WorkspaceDocumentBar from "./WorkspaceDocumentBar";
import { DocumentMoreMenu } from "./documentBarParts";

type EditorViewMode = "graph" | "chain";

/** The workflow's save readout: autosaved, so it has no Save button. */
const useWorkflowSaveStatus = (workflowId: string) => {
  const dirty = useWorkflowDirty(workflowId);
  const saveState = useWorkflowManager(
    (state) => state.workflowSaveStates?.[workflowId]
  );
  const getWorkflow = useWorkflowManager((state) => state.getWorkflow);
  const saveWorkflow = useWorkflowManager((state) => state.saveWorkflow);
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  const status: SaveStatusValue =
    saveState === "saving"
      ? "saving"
      : dirty && saveState === "error"
        ? "error"
        : dirty
          ? "dirty"
          : "saved";
  const retry = useCallback(() => {
    const workflow = getWorkflow(workflowId);
    if (!workflow) return;
    saveWorkflow(workflow).catch((error: unknown) => {
      addNotification({
        type: "error",
        alert: true,
        content: `Failed to save workflow: ${
          error instanceof Error ? error.message : "Server unreachable"
        }`
      });
    });
  }, [addNotification, getWorkflow, saveWorkflow, workflowId]);
  return { status, retry };
};

interface WorkflowDocumentBarProps {
  tab: WorkspaceTab;
}

const WorkflowDocumentBar = ({ tab }: WorkflowDocumentBarProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  // A phone keeps the bar to one row: no history pair, an icon-only switch.
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const workflowId = tab.ref;
  const { status, retry } = useWorkflowSaveStatus(workflowId);

  const undo = useTemporalNodes((state) => state.undo);
  const redo = useTemporalNodes((state) => state.redo);
  const liveCanUndo = useNodes((state) =>
    state.liveSession ? state.liveHistory.canUndo : null
  );
  const liveCanRedo = useNodes((state) =>
    state.liveSession ? state.liveHistory.canRedo : null
  );
  const temporalCanUndo = useTemporalNodes(
    (state) => state.pastStates.length > 0
  );
  const temporalCanRedo = useTemporalNodes(
    (state) => state.futureStates.length > 0
  );
  const canUndo = liveCanUndo ?? temporalCanUndo;
  const canRedo = liveCanRedo ?? temporalCanRedo;

  const { editorViewMode, setEditorViewMode, instantUpdate, setInstantUpdate } =
    useSettingsStore(
      useShallow((state) => ({
        editorViewMode: state.settings.editorViewMode,
        setEditorViewMode: state.setEditorViewMode,
        instantUpdate: state.settings.instantUpdate,
        setInstantUpdate: state.setInstantUpdate
      }))
    );

  const { conversationCollapsed, toggleConversation } = useCanvasChatDockStore(
    useShallow((state) => ({
      conversationCollapsed: state.conversationCollapsed,
      toggleConversation: state.toggleConversation
    }))
  );
  const { inspectorVisible, toggleInspector } = useRightPanelStore(
    useShallow((state) => ({
      inspectorVisible: state.panel.isVisible,
      toggleInspector: state.toggleInspector
    }))
  );
  const { conversationCount } = useCanvasConversation(workflowId);
  const conversationOpen = !conversationCollapsed;

  const { leftPanelVisible, leftPanelSize, leftPanelView, leftPanelDragging } =
    usePanelStore(
      useShallow((state) => ({
        leftPanelVisible: state.panel.isVisible,
        leftPanelSize: state.panel.panelSize,
        leftPanelView: state.panel.activeView,
        leftPanelDragging: state.panel.isDragging
      }))
    );
  // Workflow edit tabs keep the canvas full-bleed under an open floating left
  // drawer, so inset the document bar itself to clear the drawer's right edge.
  const leftDrawerOffset =
    !isMobile && leftPanelVisible
      ? effectiveLeftDrawerWidth(leftPanelSize, leftPanelView)
      : 0;

  const [settingsAnchor, setSettingsAnchor] = useState<HTMLElement | null>(
    null
  );
  const getWorkflow = useWorkflowManager((state) => state.getWorkflow);
  const workflowJSON = useNodes((state) => state.workflowJSON);
  const workflowName = useNodes((state) => state.workflow?.name);
  const activeWorkflow = settingsAnchor
    ? (getWorkflow(workflowId) ?? null)
    : null;
  const handleToggleSettings = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      setSettingsAnchor((current) => (current ? null : event.currentTarget));
    },
    []
  );
  const handleCloseSettings = useCallback(() => {
    setSettingsAnchor(null);
  }, []);
  const { openWorkflowApp, hasApp, isPending: isAppPending } = useWorkflowApp();
  const { convertToJsScript, downloadNodeScript, isExporting } =
    useWorkflowScriptExport();

  // Version history used to be a status bar tab on every workflow. It lives
  // with the workflow's other actions now, like a document's snapshots.
  const openVersionHistory = useCallback(() => {
    const bottomPanel = useBottomPanelStore.getState();
    // A closed panel keeps only the collapsed sliver's height.
    if (bottomPanel.panel.panelSize < 200) {
      bottomPanel.setSize(320);
    }
    bottomPanel.setActiveView("versions");
    bottomPanel.setVisibility(true);
  }, []);

  const downloadJson = useCallback(() => {
    const blob = new Blob([workflowJSON()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.download = `${workflowName || "workflow"}.json`;
    link.href = url;
    link.click();
    // Defer the revoke past the download; releasing it synchronously can
    // cancel the download.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [workflowJSON, workflowName]);

  const modeOptions = [
    {
      value: "graph" as const,
      label: t("i18n-cont-panels-12.toolbar.graph"),
      icon: <AccountTreeIcon />
    },
    {
      value: "chain" as const,
      label: t("i18n-cont-panels-12.toolbar.chain"),
      icon: <LinearScaleIcon />
    }
  ];

  const appLabel = hasApp
    ? t("i18n-cont-panels-12.toolbar.openApp")
    : t("i18n-cont-panels-12.toolbar.makeApp");

  return (
    <>
      <Box
        style={{ paddingLeft: leftDrawerOffset }}
        sx={{
          flexShrink: 0,
          backgroundColor: "background.paper",
          borderBottom: 1,
          borderColor: "divider",
          transition: leftPanelDragging ? "none" : `padding-left ${MOTION.slow}`,
          ...reducedMotion({ transition: MOTION.none }),
          "& > .document-bar": { borderBottom: "none" }
        }}
      >
        <WorkspaceDocumentBar
          tab={tab}
          status={<SaveStatus state={status} onRetry={retry} />}
          history={
            !isMobile && (
              <UndoRedoButtons
                canUndo={canUndo}
                canRedo={canRedo}
                onUndo={() => undo()}
                onRedo={() => redo()}
              />
            )
          }
          mode={
            <ModeSwitch<EditorViewMode>
              ariaLabel={t("i18n-cont-panels-12.toolbar.viewMode")}
              iconOnly={isMobile}
              options={modeOptions}
              value={editorViewMode}
              onChange={setEditorViewMode}
            />
          }
          view={
            <>
              <AssistantToggle
                open={conversationOpen}
                onToggle={toggleConversation}
                count={conversationCount}
              />
              <ToolbarIconButton
                icon={<SettingsOutlinedIcon />}
                tooltip={t("i18n-cont-panels-12.left.workflowSettings")}
                ariaLabel={t("i18n-cont-panels-12.left.workflowSettings")}
                active={Boolean(settingsAnchor)}
                onClick={handleToggleSettings}
              />
              <ToolbarIconButton
                icon={<TuneOutlinedIcon />}
                tooltip={
                  inspectorVisible
                    ? t("i18n-cont-panels-12.toolbar.hideInspector")
                    : t("i18n-cont-panels-12.toolbar.showInspector")
                }
                ariaLabel={t("i18n-cont-panels-12.toolbar.toggleInspector")}
                active={inspectorVisible}
                onClick={toggleInspector}
              />
            </>
          }
          actions={
            <DocumentMoreMenu
              items={(close) => [
                <MenuItemPrimitive
                  key="app"
                  label={appLabel}
                  icon={<DashboardCustomizeOutlinedIcon fontSize="small" />}
                  disabled={isAppPending}
                  onClick={() => {
                    close();
                    void openWorkflowApp();
                  }}
                />,
                <MenuItemPrimitive
                  key="instant"
                  label={t("i18n-cont-panels-12.toolbar.instantUpdate")}
                  icon={<BoltIcon fontSize="small" />}
                  checkable="checkbox"
                  checked={instantUpdate}
                  dividerAfter
                  onClick={() => {
                    close();
                    setInstantUpdate(!instantUpdate);
                  }}
                />,
                <MenuItemPrimitive
                  key="versions"
                  label={t("documentEditor.versions.toggle")}
                  icon={<HistoryIcon fontSize="small" />}
                  onClick={() => {
                    close();
                    openVersionHistory();
                  }}
                />,
                <MenuItemPrimitive
                  key="json"
                  label={t("i18n-cont-panels-12.toolbar.downloadJson")}
                  icon={<DownloadIcon fontSize="small" />}
                  onClick={() => {
                    close();
                    downloadJson();
                  }}
                />,
                <MenuItemPrimitive
                  key="js"
                  label={t("i18n-cont-panels-12.toolbar.convertToJsScript")}
                  icon={<DataObjectOutlinedIcon fontSize="small" />}
                  disabled={isExporting}
                  onClick={() => {
                    close();
                    void convertToJsScript();
                  }}
                />,
                <MenuItemPrimitive
                  key="node"
                  label={t("i18n-cont-panels-12.toolbar.downloadNodeScript")}
                  icon={<TerminalIcon fontSize="small" />}
                  disabled={isExporting}
                  onClick={() => {
                    close();
                    void downloadNodeScript();
                  }}
                />
              ]}
            />
          }
        />
      </Box>
      <Popover
        open={Boolean(settingsAnchor && activeWorkflow)}
        anchorEl={settingsAnchor}
        onClose={handleCloseSettings}
        placement="bottom-right"
        maxWidth={440}
        maxHeight="75vh"
      >
        <PanelHeader
          title={t("i18n-cont-panels-12.left.workflowSettings")}
          onClose={handleCloseSettings}
        />
        <Box sx={{ p: SPACING.lg }}>
          {activeWorkflow && <WorkflowForm workflow={activeWorkflow} />}
        </Box>
      </Popover>
    </>
  );
};

export default memo(WorkflowDocumentBar);
