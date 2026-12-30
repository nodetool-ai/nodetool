import React, { useMemo, useCallback } from "react";
import NodeInfo from "../../node_menu/NodeInfo";
import { useDraggable } from "../../../hooks/useDraggable";
import {
  EditorButton,
  CloseButton
} from "../../ui_primitives";
import { useReactFlow } from "@xyflow/react";
import useNodeMenuStore from "../../../stores/NodeMenuStore";
import useMetadataStore from "../../../stores/MetadataStore";
import { usePanelStore } from "../../../stores/PanelStore";
import { useNodes } from "../../../contexts/NodeContext";
import { shallow } from "zustand/shallow";
import { useTranslation } from "react-i18next";
import "./DraggableNodeDocumentation.css";

interface DraggableNodeDocumentationProps {
  nodeType: string;
  position: { x: number; y: number };
  onClose: () => void;
}

const DraggableNodeDocumentation: React.FC<DraggableNodeDocumentationProps> = ({
  nodeType,
  position,
  onClose
}) => {
  const nodeMetadata = useMetadataStore((state) =>
    state.getMetadata(nodeType ?? "")
  );
  const nodeRef = useDraggable<HTMLDivElement>({
    handle: ".handle",
    defaultPosition: position
  });
  const { createNode, addNode } = useNodes((state) => ({
    createNode: state.createNode,
    addNode: state.addNode
  }), shallow);
  const reactFlowInstance = useReactFlow();
  const openNodeMenu = useNodeMenuStore((state) => state.openNodeMenu);
  const panelSize = usePanelStore((state) => state.panel.panelSize);
  const { t } = useTranslation();
  const handleAddNode = useCallback(() => {
    if (nodeMetadata && nodeRef.current) {
      const rect = nodeRef.current.getBoundingClientRect();
      const newPosition = reactFlowInstance.screenToFlowPosition({
        x: rect.right + 20,
        y: rect.top
      });

      const newNode = createNode(nodeMetadata, newPosition);
      newNode.selected = true;
      addNode(newNode);
      onClose();
    }
  }, [nodeMetadata, nodeRef, createNode, addNode, reactFlowInstance, onClose]);

  const handleOpenNodeMenu = useCallback(() => {
    if (nodeType) {
      openNodeMenu({
        x: panelSize,
        y: 100
      });
    }
  }, [nodeType, openNodeMenu, panelSize]);

  const content = useMemo(() => {
    if (!nodeMetadata)
      {return (
        <div className="warning">
          {nodeType} <br />
          <span className="warning-detail">
            {t("i18n-next113.help.nodeDoesNotExist")}
          </span>
          <EditorButton
            variant="outlined"
            density="compact"
            className="open-node-menu-button nt-web-draggable-node-documentation-bdf8eb-sx-1"
            onClick={handleOpenNodeMenu}
          >
            {t("i18n-next113.help.searchSimilarNodes")}
          </EditorButton>
        </div>
      );}
    return (
      <>
        <NodeInfo nodeMetadata={nodeMetadata} />
        <EditorButton
          variant="contained"
          density="normal"
          onClick={handleAddNode}
          className="nt-web-draggable-node-documentation-bdf8eb-sx-2"
        >
          {t("i18n-next113.help.addNode")}
        </EditorButton>
      </>
    );
  }, [
    nodeMetadata,
    nodeType,
    handleAddNode,
    handleOpenNodeMenu,
    t
  ]);

  return (
    <div className="draggable-node-documentation" ref={nodeRef}>
      <div className="handle"></div>
      <CloseButton
        className="close-button"
        onClick={onClose}
        tooltip={t("i18n-next113.help.closeDocumentation")}
      />
      <div className="content">{content}</div>
    </div>
  );
};

export default React.memo(DraggableNodeDocumentation);
