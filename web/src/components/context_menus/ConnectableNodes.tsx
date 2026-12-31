import { useTranslation } from "react-i18next";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { shallow } from "zustand/shallow";

import useConnectableNodesStore, { ConnectableNodesState } from "../../stores/ConnectableNodesStore";
import { useReactFlow } from "@xyflow/react";
import {
  isConnectable,
  Slugify,
  typeToString
} from "../../utils/TypeHandler";
import { NodeMetadata } from "../../stores/ApiTypes";
import { rankSearchNodes } from "../../utils/nodeSearch";

import NodeItem from "../node_menu/NodeItem";
import {
  Text,
  Box,
  ContextMenu,
  SearchInput,
  VirtualList
} from "../ui_primitives";
import { useNodes } from "../../contexts/NodeContext";
import { useRecentNodesStore } from "../../stores/RecentNodesStore";
import { useAutoFocusEnabled } from "../../hooks/useAutoFocusEnabled";
import { useContextMenuActions } from "../../stores/ContextMenuStore";
import type {
  ConnectionMatchMenuPayload,
  ConnectionMatchOption
} from "./ConnectionMatchMenu";
import "./ConnectableNodes.css";

const NODE_ROW_HEIGHT = 34;
const VIRTUAL_SCROLL_OVERSCAN_NORMAL = 25;

const searchNodesHelper = (
  nodes: NodeMetadata[],
  searchTerm: string,
  recentNodeTypes: readonly string[]
): NodeMetadata[] => {
  return rankSearchNodes(nodes, searchTerm, recentNodeTypes);
};

export const getCompatibleConnectableInputs = (
  metadata: NodeMetadata,
  typeMetadata: NonNullable<ConnectableNodesState["typeMetadata"]>
) => {
  const properties = metadata.properties || [];
  const compatibleProperties = properties.filter((property) =>
    isConnectable(typeMetadata, property.type, true)
  );

  if (compatibleProperties.length === 0) {
    return [];
  }

  // A property typed `any` accepts everything, so it is the weakest match —
  // pick a typed one when the node has both.
  const typedProperties = compatibleProperties.filter(
    (property) => property.type.type !== "any"
  );
  const candidates =
    typedProperties.length > 0 ? typedProperties : compatibleProperties;

  const inputFields = metadata.input_fields ?? [];
  const declaredInputs = candidates.filter((property) =>
    inputFields.includes(property.name)
  );
  return declaredInputs.length > 0 ? declaredInputs : candidates;
};

/** Compatible output slots, excluding `any` when a typed match exists. */
export const getCompatibleConnectableOutputs = (
  metadata: NodeMetadata,
  typeMetadata: NonNullable<ConnectableNodesState["typeMetadata"]>
) => {
  const compatibleOutputs = (metadata.outputs || []).filter((output) =>
    isConnectable(output.type, typeMetadata, true)
  );

  if (compatibleOutputs.length === 0) {
    return [];
  }

  const typedOutputs = compatibleOutputs.filter(
    (output) => output.type.type !== "any"
  );
  return typedOutputs.length > 0 ? typedOutputs : compatibleOutputs;
};

const ConnectableNodes: React.FC = React.memo(function ConnectableNodes() {
  const { t } = useTranslation();
  const [searchTerm, setSearchTerm] = useState("");
  const reactFlowInstance = useReactFlow();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const autoFocusEnabled = useAutoFocusEnabled();
  const { openContextMenu } = useContextMenuActions();
  const recentNodes = useRecentNodesStore((state) => state.recentNodes);
  const recentNodeTypes = useMemo(
    () => recentNodes.map((node) => node.nodeType),
    [recentNodes]
  );

  const storeSelector = useCallback(
    (state: ConnectableNodesState) => ({
      connectableNodes: state.getConnectableNodes(),
      typeMetadata: state.typeMetadata,
      filterType: state.filterType,
      isVisible: state.isVisible,
      menuPosition: state.menuPosition,
      hideMenu: state.hideMenu,
      sourceHandle: state.sourceHandle,
      targetHandle: state.targetHandle,
      nodeId: state.nodeId
    }),
    []
  );

  const {
    connectableNodes,
    typeMetadata,
    filterType,
    isVisible,
    menuPosition,
    hideMenu,
    sourceHandle,
    targetHandle,
    nodeId
  } = useConnectableNodesStore(storeSelector, shallow);

  const filteredNodes = useMemo(
    () => searchNodesHelper(connectableNodes, searchTerm, recentNodeTypes),
    [connectableNodes, recentNodeTypes, searchTerm]
  );

  const totalCount = filteredNodes.length;

  const { createNode, addNode, addEdge, generateEdgeId } = useNodes(
    (state) => ({
      createNode: state.createNode,
      addNode: state.addNode,
      addEdge: state.addEdge,
      generateEdgeId: state.generateEdgeId
    }),
    shallow
  );

  const createConnectableNode = useCallback(
    (metadata: NodeMetadata) => {
      if (!metadata) {return;}

      const newNode = createNode(
        metadata,
        reactFlowInstance.screenToFlowPosition({
          x:
            filterType === "input"
              ? (menuPosition?.x || 500) - 50
              : menuPosition?.x || 0,
          y: menuPosition?.y || 0
        })
      );
      newNode.width = 200;
      newNode.height = 200;

      if (nodeId) {
        // When filterType is "input", we're looking at nodes with compatible inputs
        // because we started from an output handle
        if (filterType === "input" && typeMetadata) {
          const compatibleInputs = getCompatibleConnectableInputs(
            metadata,
            typeMetadata
          );
          if (compatibleInputs.length === 0) {return;}
          if (compatibleInputs.length > 1) {
            const options: ConnectionMatchOption[] = compatibleInputs.map(
              (property) => ({
                id: property.name,
                label: `Connect to: ${property.name}`,
                typeLabel: typeToString(property.type),
                connection: {
                  source: nodeId,
                  target: newNode.id,
                  sourceHandle,
                  targetHandle: property.name
                }
              })
            );
            const payload: ConnectionMatchMenuPayload = {
              options,
              onSelect: (option) => {
                addNode(newNode);
                addEdge({
                  ...option.connection,
                  id: generateEdgeId(),
                  type: "default",
                  className: Slugify(typeMetadata.type || "")
                });
              }
            };
            openContextMenu(
              "connection-match-menu",
              newNode.id,
              menuPosition?.x ?? 0,
              menuPosition?.y ?? 0,
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              payload
            );
            return;
          }
          const property = compatibleInputs[0];
          const edge = {
            id: generateEdgeId(),
            source: nodeId, // FROM existing node
            target: newNode.id, // TO new node
            sourceHandle: sourceHandle,
            targetHandle: property.name,
            type: "default",
            className: Slugify(typeMetadata?.type || "")
          };
          addNode(newNode);
          addEdge(edge);
          return;
        }

        // When filterType is "output", we're looking at nodes with compatible outputs
        // because we started from an input handle
        if (filterType === "output" && typeMetadata) {
          const compatibleOutputs = getCompatibleConnectableOutputs(
            metadata,
            typeMetadata
          );
          if (compatibleOutputs.length === 0) {return;}
          const primaryOutput = compatibleOutputs.find(
            (output) => output.name === metadata.primary_output
          );
          if (compatibleOutputs.length > 1 && !primaryOutput) {
            const options: ConnectionMatchOption[] = compatibleOutputs.map(
              (output) => ({
                id: output.name,
                label: `Connect from: ${output.name}`,
                typeLabel: typeToString(output.type),
                connection: {
                  source: newNode.id,
                  target: nodeId,
                  sourceHandle: output.name,
                  targetHandle
                }
              })
            );
            const payload: ConnectionMatchMenuPayload = {
              options,
              onSelect: (option) => {
                addNode(newNode);
                addEdge({
                  ...option.connection,
                  id: generateEdgeId(),
                  type: "default",
                  className: Slugify(typeMetadata.type || "")
                });
              }
            };
            openContextMenu(
              "connection-match-menu",
              newNode.id,
              menuPosition?.x ?? 0,
              menuPosition?.y ?? 0,
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              payload
            );
            return;
          }
          const output = primaryOutput ?? compatibleOutputs[0];
          const edge = {
            id: generateEdgeId(),
            source: newNode.id, // FROM new node
            target: nodeId, // TO existing node
            sourceHandle: output.name,
            targetHandle: targetHandle,
            type: "default",
            className: Slugify(typeMetadata?.type || "")
          };
          addNode(newNode);
          addEdge(edge);
          return;
        }
      }

      addNode(newNode);
    },
    [
      reactFlowInstance,
      nodeId,
      typeMetadata,
      filterType,
      sourceHandle,
      targetHandle,
      menuPosition,
      createNode,
      addNode,
      addEdge,
      generateEdgeId,
      openContextMenu
    ]
  );

  const handleSearchKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      hideMenu();
    } else {
      e.stopPropagation();
    }
  }, [hideMenu]);

  const handleNodeClick = useCallback((nodeMetadata: NodeMetadata) => {
    createConnectableNode(nodeMetadata);
    hideMenu();
  }, [createConnectableNode, hideMenu]);

  const handleDragStart = useCallback(
    (_node: NodeMetadata, _event: React.DragEvent<HTMLDivElement>) => {},
    []
  );

  const itemProps = useCallback(
    () => ({ className: "node-item-container" }),
    []
  );

  const renderNode = useCallback(
    (nodeMetadata: NodeMetadata) =>
      nodeMetadata ? (
        <NodeItem
          node={nodeMetadata}
          onDragStart={handleDragStart}
          onClick={handleNodeClick}
          showFavoriteButton={false}
        />
      ) : null,
    [handleDragStart, handleNodeClick]
  );

  // Skipped on touch, where the virtual keyboard would cover the menu.
  useEffect(() => {
    if (!isVisible || !autoFocusEnabled) {
      return;
    }
    const timeout = window.setTimeout(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [isVisible, autoFocusEnabled]);

  if (!menuPosition || !isVisible) {return null;}

  return (
    <ContextMenu
      open={isVisible}
      onContextMenu={(event) => event.preventDefault()}
      position={menuPosition}
      onClose={hideMenu}
      transitionDuration={200}
      paperClassName="connectable-nodes-paper"
    >
      <Box className="connectable-nodes-header">
          <div onClick={(e) => e.stopPropagation()}>
            <SearchInput
              ref={searchInputRef}
              className="connectable-nodes-search"
              value={searchTerm}
              onChange={setSearchTerm}
              onKeyDown={handleSearchKeyDown}
              escapeClears={false}
              placeholder={t("screen_editor.searchNodes")}
              autoFocus={isVisible}
              fullWidth
            />
          </div>
      </Box>

      {totalCount === 0 ? (
        <div
          className="connectable-nodes-content connectable-nodes-content--empty"
        >
          <Box className="nt-web-connectable-nodes-573581-sx-1">
            <Text size="small">
              {t("screen_editor.noNodesMatch", { query: searchTerm })}
            </Text>
          </Box>
        </div>
      ) : (
        <VirtualList
          className="connectable-nodes-content"
          items={filteredNodes}
          estimateSize={NODE_ROW_HEIGHT}
          overscan={VIRTUAL_SCROLL_OVERSCAN_NORMAL}
          getItemKey={(node, index) => node?.node_type ?? index}
          getItemProps={itemProps}
          ariaLabel={t("screen_editor.connectableNodes")}
          renderItem={renderNode}
        />
      )}
    </ContextMenu>
  );
});

export default ConnectableNodes;
