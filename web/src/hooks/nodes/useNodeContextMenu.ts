import { useCallback } from "react";

import { Node } from "@xyflow/react";
import useContextMenuStore from "../../stores/ContextMenuStore";
import { NodeData } from "../../stores/NodeData";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useClipboard } from "../browser/useClipboard";

import { useNodes } from "../../contexts/NodeContext";
import {
  constantToInputType,
  inputToConstantType
} from "../../utils/NodeTypeMapping";
import { openPageTab } from "../../components/workspace/openPageTab";
import { useRunFromHere } from "./useRunFromHere";
import { useDuplicateNodes } from "../useDuplicate";
import { useCopyPaste } from "../handlers/useCopyPaste";
import { useToggleCollapse } from "./useToggleCollapse";
import { shallow } from "zustand/shallow";

interface UseNodeContextMenuReturn {
  menuPosition: { x: number; y: number } | null;
  closeContextMenu: () => void;
  nodeId: string | null;
  node: Node<NodeData> | null;
  nodeData: NodeData | undefined;
  handlers: {
    handleToggleComment: () => void;
    handleRunFromHere: () => void;
    handleToggleBypass: () => void;
    handleCopyMetadataToClipboard: () => void;
    handleFindTemplates: () => void;
    handleSelectAllSameType: () => void;
    handleDeleteNode: () => void;
    handleConvertToInput: () => void;
    handleConvertToConstant: () => void;
    handleDuplicate: () => void;
    handleDuplicateVertical: () => void;
    handleCopy: () => void;
    handleCut: () => void;
    handleToggleCollapsed: () => void;
  };
  conditions: {
    hasCommentTitle: boolean;
    isBypassed: boolean;
    canConvertToInput: boolean;
    canConvertToConstant: boolean;
    isWorkflowRunning: boolean;
    isInGroup: boolean;
    isCollapsed: boolean;
  };
}

export function useNodeContextMenu(): UseNodeContextMenuReturn {
  const menuPosition = useContextMenuStore((state) => state.menuPosition);
  const closeContextMenu = useContextMenuStore(
    (state) => state.closeContextMenu
  );
  const nodeId = useContextMenuStore((state) => state.nodeId);

  const {
    updateNodeData,
    convertNodeType,
    selectNodesByType,
    deleteNodes,
    getSelectedNodes,
    toggleBypass,
    nodes,
    setSelectedNodes
  } = useNodes((state) => ({
    updateNodeData: state.updateNodeData,
    convertNodeType: state.convertNodeType,
    selectNodesByType: state.selectNodesByType,
    deleteNodes: state.deleteNodes,
    getSelectedNodes: state.getSelectedNodes,
    toggleBypass: state.toggleBypass,
    nodes: state.nodes,
    setSelectedNodes: state.setSelectedNodes
  }), shallow);

  const rawNode = nodeId ? nodes.find((n) => n.id === nodeId) : undefined;
  const node = rawNode as Node<NodeData> | null;
  const nodeData = node?.data;
  const { writeClipboard } = useClipboard();
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const { runFromHere, isWorkflowRunning } = useRunFromHere(node);

  const hasCommentTitle = Boolean(nodeData?.title?.trim());
  const isBypassed = Boolean(nodeData?.bypassed);
  const selectedNodes = getSelectedNodes();

  const handleToggleComment = useCallback(() => {
    if (!nodeId) {
      return;
    }
    updateNodeData(nodeId, { title: hasCommentTitle ? "" : "comment" });
    closeContextMenu();
  }, [closeContextMenu, hasCommentTitle, nodeId, updateNodeData]);

  const handleRunFromHere = useCallback(() => {
    runFromHere();
    closeContextMenu();
  }, [runFromHere, closeContextMenu]);

  const handleToggleBypass = useCallback(() => {
    if (!nodeId) {
      return;
    }
    toggleBypass(nodeId);
    closeContextMenu();
  }, [closeContextMenu, nodeId, toggleBypass]);

  const handleCopyMetadataToClipboard = useCallback(() => {
    if (nodeId && nodeData) {
      addNotification({
        type: "info",
        alert: true,
        content: "Copied node data to the clipboard"
      });
      writeClipboard(JSON.stringify(nodeData, null, 2), true, true);
      closeContextMenu();
    }
  }, [nodeId, nodeData, addNotification, writeClipboard, closeContextMenu]);

  const handleFindTemplates = useCallback(() => {
    openPageTab("examples");
    closeContextMenu();
  }, [closeContextMenu]);

  const handleSelectAllSameType = useCallback(() => {
    if (node?.type) {
      selectNodesByType(node.type);
      closeContextMenu();
    }
  }, [closeContextMenu, node?.type, selectNodesByType]);

  const handleDeleteNode = useCallback(() => {
    if (nodeId) {
      // Act on the selection only when the clicked node is part of it.
      const inSelection = selectedNodes.some((n) => n.id === nodeId);
      deleteNodes(
        inSelection && selectedNodes.length > 1
          ? selectedNodes.map((n) => n.id)
          : [nodeId]
      );
    }
    closeContextMenu();
  }, [closeContextMenu, deleteNodes, nodeId, selectedNodes]);

  const handleConvertToInput = useCallback(() => {
    if (!node || !nodeId) {
      return;
    }
    const targetType = constantToInputType(node?.type ?? "");
    if (targetType) {
      const match = targetType.match(/nodetool\.input\.(\w+)Input$/);
      const name = match ? match[1].toLowerCase() : "input";
      const converted = convertNodeType(nodeId, targetType, {
        ...nodeData?.properties,
        name
      });
      if (converted) {
        console.info("Converted constant node to input node", {
          from: node.type,
          to: targetType
        });
        addNotification({
          type: "info",
          alert: false,
          content: `Converted to ${targetType.split(".").pop()}`
        });
      }
    }
    closeContextMenu();
  }, [
    node,
    nodeId,
    nodeData,
    convertNodeType,
    addNotification,
    closeContextMenu
  ]);

  const handleConvertToConstant = useCallback(() => {
    if (!node || !nodeId) {
      return;
    }
    const targetType = inputToConstantType(node?.type ?? "");
    if (targetType) {
      const converted = convertNodeType(nodeId, targetType, {
        ...nodeData?.properties
      });
      if (converted) {
        console.info("Converted input node to constant node", {
          from: node.type,
          to: targetType
        });
        addNotification({
          type: "info",
          alert: false,
          content: `Converted to ${targetType.split(".").pop()}`
        });
      }
    }
    closeContextMenu();
  }, [
    node,
    nodeId,
    nodeData,
    convertNodeType,
    addNotification,
    closeContextMenu
  ]);

  const duplicateNode = useDuplicateNodes(false, true);
  const duplicateNodeVertical = useDuplicateNodes(true, true);

  const handleDuplicate = useCallback(() => {
    if (!node) {
      return;
    }
    // Select the current node if it's not already selected
    const selectedNodes = getSelectedNodes();
    if (!selectedNodes.some((n) => n.id === node.id)) {
      setSelectedNodes([node]);
    }
    duplicateNode();
    closeContextMenu();
  }, [node, getSelectedNodes, setSelectedNodes, duplicateNode, closeContextMenu]);

  const handleDuplicateVertical = useCallback(() => {
    if (!node) {
      return;
    }
    // Select the current node if it's not already selected
    const selectedNodes = getSelectedNodes();
    if (!selectedNodes.some((n) => n.id === node.id)) {
      setSelectedNodes([node]);
    }
    duplicateNodeVertical();
    closeContextMenu();
  }, [
    node,
    getSelectedNodes,
    setSelectedNodes,
    duplicateNodeVertical,
    closeContextMenu
  ]);

  const { handleCopy: copyNodes, handleCut: cutNodes } = useCopyPaste();
  const toggleCollapse = useToggleCollapse();

  // Like Delete: the whole selection when the clicked node is part of it.
  const actsOnSelection =
    !!nodeId &&
    selectedNodes.length > 1 &&
    selectedNodes.some((n) => n.id === nodeId);

  const handleCopy = useCallback(() => {
    if (nodeId) {
      void copyNodes(actsOnSelection ? undefined : nodeId);
    }
    closeContextMenu();
  }, [copyNodes, nodeId, actsOnSelection, closeContextMenu]);

  const handleCut = useCallback(() => {
    if (nodeId) {
      void cutNodes(actsOnSelection ? undefined : nodeId);
    }
    closeContextMenu();
  }, [cutNodes, nodeId, actsOnSelection, closeContextMenu]);

  const handleToggleCollapsed = useCallback(() => {
    if (nodeId) {
      toggleCollapse([nodeId]);
    }
    closeContextMenu();
  }, [toggleCollapse, nodeId, closeContextMenu]);

  const isCollapsed = Boolean(nodeData?.collapsed);

  const canConvertToInput = Boolean(
    nodeId && constantToInputType(node?.type ?? "")
  );
  const canConvertToConstant = Boolean(
    nodeId && inputToConstantType(node?.type ?? "")
  );
  const isInGroup = Boolean(node?.parentId);

  return {
    menuPosition,
    closeContextMenu,
    nodeId,
    node: node || null,
    nodeData,
    handlers: {
      handleToggleComment,
      handleRunFromHere,
      handleToggleBypass,
      handleCopyMetadataToClipboard,
      handleFindTemplates,
      handleSelectAllSameType,
      handleDeleteNode,
      handleConvertToInput,
      handleConvertToConstant,
      handleDuplicate,
      handleDuplicateVertical,
      handleCopy,
      handleCut,
      handleToggleCollapsed
    },
    conditions: {
      hasCommentTitle,
      isBypassed,
      canConvertToInput,
      canConvertToConstant,
      isWorkflowRunning,
      isInGroup,
      isCollapsed
    }
  };
}
