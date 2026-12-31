import { memo, useCallback, useState, useRef, useEffect } from "react";
import { useTranslation } from "react-i18next";

import { LoadingSpinner, Box, Dialog } from "../ui_primitives";
// store
import useNodeMenuStore from "../../stores/NodeMenuStore";
//css
import "../../styles/base.css";
import "../../styles/nodes.css";
import "../../styles/properties.css";
import "../../styles/interactions.css";
import "../../styles/special_nodes.css";
import "../../styles/handle_edge_tooltip.css";
import "./NodeEditor.css";

//hooks
import { useAssetUpload } from "../../serverState/useAssetUpload";
// constants
import DraggableNodeDocumentation from "../content/Help/DraggableNodeDocumentation";
import isEqual from "../../utils/isEqual";
import { useShallow } from "zustand/react/shallow";
import ReactFlowWrapper from "../node/ReactFlowWrapper";
import { DATA_TYPES } from "../../config/data_types";
import { useTemporalNodes, useNodeStoreRef } from "../../contexts/NodeContext";
import NodeMenu from "../node_menu/NodeMenu";
import { useNodeEditorShortcuts } from "../../hooks/useNodeEditorShortcuts";
import { useWorkflowAutosave } from "../../hooks/useWorkflowAutosave";
import KeyboardShortcutsView from "../content/Help/KeyboardShortcutsView";
import { NODE_EDITOR_SHORTCUTS } from "../../config/shortcuts";
import CommandMenu from "../menus/CommandMenu";
import { useCombo } from "../../stores/KeyPressedStore";
import { isMac } from "../../utils/platform";
import { EditorUiProvider } from "../editor_ui";
import type React from "react";
import FindInWorkflowDialog from "./FindInWorkflowDialog";
import WorkflowShareDialogHost from "../workflows/WorkflowShareDialogHost";
import SelectionActionToolbar from "./SelectionActionToolbar";
import NodeInfoPanel from "./NodeInfoPanel";
import { useInspectedNodeStore } from "../../stores/InspectedNodeStore";
import { useNodes } from "../../contexts/NodeContext";
import { useWorkflowRuntimeCheck } from "../../hooks/useWorkflowRuntimeCheck";
import RuntimeInstallDialog from "./RuntimeInstallDialog";
import { useAutoEnableNodePacks } from "../../hooks/useAutoEnableNodePacks";
import { useRevealInspectorOnSelection } from "../../hooks/useRevealInspectorOnSelection";

declare global {
  interface Window {
    __beforeUnloadListenerAdded?: boolean;
  }
}

const DATA_TYPE_STYLE_ID = "nt-node-editor-data-type-styles";

const ensureDataTypeStyles = (): void => {
  if (typeof document === "undefined" || document.getElementById(DATA_TYPE_STYLE_ID)) {
    return;
  }
  let rules =
    ".react-flow__edge.selected .react-flow__edge-path, .react-flow__edge:focus .react-flow__edge-path, .react-flow__edge:focus-visible .react-flow__edge-path { stroke: #fff; }";
  for (const key in DATA_TYPES) {
    const { color, textColor, slug } = DATA_TYPES[key];
    rules += `
      .node-menu ul li.${slug} { border-left: 4px solid ${color}; }
      .react-flow g.custom-connection-line path.${slug} { stroke-width: 2; stroke: ${color}; }
      .react-flow g.custom-connection-line rect.${slug} { stroke-width: 2; fill: ${color}; }
      .react-flow .react-flow__edge.${slug} .react-flow__edge-path { stroke-width: 2; }
      .react-flow .react-flow__edge.${slug} .react-flow__edge-textwrapper .react-flow__edge-textbg { fill: ${color}; }
      .react-flow__edge.${slug} .react-flow__edge-textwrapper .react-flow__edge-text { stroke-width: 2; fill: ${textColor}; }
      .react-flow__handle-left.${slug}, .react-flow__handle-right.${slug} { background-color: ${color}; }
    `;
  }
  const style = document.createElement("style");
  style.id = DATA_TYPE_STYLE_ID;
  style.textContent = rules;
  document.head.appendChild(style);
};

interface NodeEditorProps {
  workflowId: string;
  active: boolean;
}

const NodeEditor: React.FC<NodeEditorProps> = ({ workflowId, active }) => {
  const { t } = useTranslation();
  useEffect(() => {
    ensureDataTypeStyles();
  }, []);
  /* USE STORE */
  const isUploading = useAssetUpload((state) => state.isUploading);
  // Use getSelectedNodeCount to avoid re-renders when nodes are moved (getSelectedNodes returns new array reference on move)
  const selectedNodeCount = useNodes((state) => state.getSelectedNodeCount());
  const store = useNodeStoreRef();
  const [showShortcuts, setShowShortcuts] = useState(false);
  const reactFlowWrapperRef = useRef<HTMLDivElement>(null);
  const editorRoot = useCallback(() => reactFlowWrapperRef.current, []);
  useNodeEditorShortcuts(
    active,
    () => setShowShortcuts((v) => !v),
    editorRoot
  );
  // Periodic autosave runs for every mounted tab, not just the active one.
  useWorkflowAutosave();

  const { missing: missingRuntimes } = useWorkflowRuntimeCheck(workflowId);
  // Let the user dismiss the install prompt without acting on it.
  const [runtimeDialogDismissed, setRuntimeDialogDismissed] = useState(false);
  // Re-show the prompt when switching to a different workflow.
  useEffect(() => {
    setRuntimeDialogDismissed(false);
  }, [workflowId]);

  // Enable provider packs whose API key is set, and packs used by the loaded
  // workflow, so their nodes register without a manual step.
  useAutoEnableNodePacks(active);

  // Subscribe only to undo/redo functions to prevent re-renders on history changes
  const undo = useTemporalNodes((state) => state.undo);
  const redo = useTemporalNodes((state) => state.redo);
  const toggleInspectedNode = useInspectedNodeStore((state) => state.toggleInspectedNode);

  useRevealInspectorOnSelection(active, selectedNodeCount);

  // Keyboard shortcut for Node Info Panel (Ctrl+I / Meta+I)
  const nodeInfoCombo = isMac() ? ["meta", "i"] : ["control", "i"];
  useCombo(
    nodeInfoCombo,
    () => {
      if (active) {
        const selectedIds = store.getState().getSelectedNodeIds();
        if (selectedIds.length > 0) {
          toggleInspectedNode(selectedIds[0]);
        }
      }
    },
    true,
    active
  );

  // OPEN NODE MENU
  const {
    selectedNodeType,
    documentationPosition,
    showDocumentation,
    closeDocumentation
  } = useNodeMenuStore(
    useShallow((state) => ({
      selectedNodeType: state.selectedNodeType,
      documentationPosition: state.documentationPosition,
      showDocumentation: state.showDocumentation,
      closeDocumentation: state.closeDocumentation
    }))
  );

  return (
    <>
      {showDocumentation && selectedNodeType && (
        <DraggableNodeDocumentation
          nodeType={selectedNodeType}
          position={documentationPosition}
          onClose={closeDocumentation}
        />
      )}
      <EditorUiProvider scope="node">
        <Box
          ref={reactFlowWrapperRef}
          className="node-editor"
        >
          {isUploading && (
            <div className="loading-overlay">
              <LoadingSpinner size="medium" text={t("nodeEditor.uploadingAssets")} />
            </div>
          )}
          <ReactFlowWrapper workflowId={workflowId} active={active} />
          {active && (
            <>
              <SelectionActionToolbar
                visible={selectedNodeCount >= 2}
              />
              <NodeInfoPanel />
              <NodeMenu focusSearchInput={true} />
              <CommandMenu undo={undo} redo={redo} />
              <FindInWorkflowDialog workflowId={workflowId} />
              <WorkflowShareDialogHost />
              <Dialog
                open={showShortcuts}
                onClose={() => setShowShortcuts(false)}
                title={t("nodeEditor.keyboardShortcuts")}
                maxWidth="lg"
                fullWidth
              >
                <KeyboardShortcutsView shortcuts={NODE_EDITOR_SHORTCUTS} />
              </Dialog>
            </>
          )}
        </Box>
      </EditorUiProvider>

      <RuntimeInstallDialog
        missing={missingRuntimes}
        open={missingRuntimes.length > 0 && !runtimeDialogDismissed}
        onClose={() => setRuntimeDialogDismissed(true)}
      />
    </>
  );
};
export default memo(NodeEditor, isEqual);
