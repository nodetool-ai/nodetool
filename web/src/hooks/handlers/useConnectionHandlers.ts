import { useCallback, useRef } from "react";
import { Connection, type OnConnectStart, type OnConnectEnd } from "@xyflow/react";
import { useShallow } from "zustand/react/shallow";
import useConnectionStore from "../../stores/ConnectionStore";
import useContextMenu from "../../stores/ContextMenuStore";
import { isConnectable, Slugify, typeToString } from "../../utils/TypeHandler";
import {
  findOutputHandle,
  findInputHandle,
  getAllInputHandles,
  getAllOutputHandles
} from "../../utils/handleUtils";
import { useNotificationStore } from "../../stores/NotificationStore";
import useMetadataStore from "../../stores/MetadataStore";
import { useNodes, useNodeStoreRef } from "../../contexts/NodeContext";
import { runAsOneUndoEntry } from "../../utils/runAsOneUndoEntry";
import {
  ConnectionMatchMenuPayload,
  ConnectionMatchOption
} from "../../components/context_menus/ConnectionMatchMenu";
import {
  isDynamicSchemaNodeType,
  PREVIEW_NODE_TYPE,
  REROUTE_NODE_TYPE
} from "../../constants/nodeTypes";
import { wouldCreateCycle } from "../../utils/graphCycle";
import { dynamicInputSlotPatch } from "../../utils/dynamicSlots";
import { CONTROL_HANDLE_ID } from "../../stores/graphEdgeToReactFlowEdge";
import { shallow } from "zustand/shallow";
import { isFunction } from "../../utils/typePredicates";

const PREVIEW_VALUE_HANDLE = "value";
const REROUTE_INPUT_HANDLE = "input_value";
const REROUTE_OUTPUT_HANDLE = "output";

/**
 * The drop target reaches here as `EventTarget`. Everything below needs
 * `classList` and `closest`, and every real `HTMLElement` carries both — so
 * check for those rather than `instanceof HTMLElement`, which is also false
 * for an element from another document (an iframe, or jsdom's second realm).
 */
const isElementTarget = (target: EventTarget | null): target is HTMLElement => {
  if (target === null || !("classList" in target)) {
    return false;
  }
  // SAFETY: "classList" is present, so the target is element-shaped; the
  // checks below confirm the members this file calls.
  const element = target as HTMLElement;
  return typeof element.classList === "object" && isFunction(element.closest);
};

const findClassNameinElementOrParents = (
  element: HTMLElement,
  className: string
) => {
  if (element.classList.contains(className)) {
    return true;
  }
  if (element.parentElement) {
    return findClassNameinElementOrParents(element.parentElement, className);
  }
  return false;
};

export default function useConnectionHandlers() {
  const connectionCreated = useRef(false);
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  const { updateNodeData } = useNodes((state) => ({
    updateNodeData: state.updateNodeData
  }), shallow);
  const { connecting, startConnecting, endConnecting } = useConnectionStore(
    useShallow((state) => ({
      connecting: state.connecting,
      startConnecting: state.startConnecting,
      endConnecting: state.endConnecting
    }))
  );

  const { findNode, onConnect, edges, setConnectionAttempted } = useNodes(
    (state) => ({
      findNode: state.findNode,
      onConnect: state.onConnect,
      edges: state.edges,
      setConnectionAttempted: state.setConnectionAttempted
    }),
    shallow
  );
  const getMetadata = useMetadataStore((state) => state.getMetadata);
  const { openContextMenu } = useContextMenu();
  const nodeStore = useNodeStoreRef();
  const hasEdgeInto = useCallback(
    (nodeId: string, handle: string): boolean =>
      nodeStore
        .getState()
        .edges.some(
          (edge) => edge.target === nodeId && edge.targetHandle === handle
        ),
    [nodeStore]
  );

  const onConnectStart: OnConnectStart = useCallback(
    (_event, { nodeId, handleId, handleType }) => {
      if (!nodeId || !handleId || !handleType) {
        console.warn("Missing required data for connection start");
        return;
      }

      const node = findNode(nodeId);
      if (!node) {
        console.warn(`Node with id ${nodeId} not found`);
        return;
      }

      const nodeMetadata = getMetadata(node.type || "");
      if (!nodeMetadata) {
        console.warn(`Metadata for node type ${node.type} not found`);
        return;
      }

      connectionCreated.current = false;

      try {
        const node = findNode(nodeId);
        if (!node) {
          console.warn(`Node with id ${nodeId} not found`);
          return;
        }
        startConnecting(node, handleId, handleType, nodeMetadata);
      } catch (error) {
        console.error("Error starting connection:", error);
        endConnecting();
      }
    },
    [findNode, startConnecting, endConnecting, getMetadata]
  );

  const handleOnConnect = useCallback(
    (connection: Connection) => {
      const { source, sourceHandle, target, targetHandle } = connection;
      const sourceNode = findNode(source);
      const targetNode = findNode(target);
      if (!sourceNode || !targetNode) {
        console.warn("Invalid source or target node", { source, target });
        return;
      }
      if (!sourceHandle || !targetHandle) {
        console.warn(
          `Invalid source or target handle. Source: ${sourceHandle}, Target: ${targetHandle}`
        );
        return;
      }

      // Control edge: skip type validation, delegate to NodeStore
      if (targetHandle === CONTROL_HANDLE_ID || sourceHandle === CONTROL_HANDLE_ID) {
        if (wouldCreateCycle(edges, source, target)) {
          addNotification({
            type: "warning",
            alert: true,
            content: "Cannot create a cyclic connection"
          });
          return;
        }
        // Normalize: control edges always use __control__ for both handles
        const controlConnection: Connection = {
          source,
          sourceHandle: CONTROL_HANDLE_ID,
          target,
          targetHandle: CONTROL_HANDLE_ID
        };
        connectionCreated.current = true;
        onConnect(controlConnection);
        return;
      }

      const sourceMetadata = getMetadata(sourceNode.type || "");
      const targetMetadata = getMetadata(targetNode.type || "");

      if (!sourceMetadata || !targetMetadata) {
        console.warn("Missing metadata for source or target node");
        return;
      }

      const sourceHandleMetadata = findOutputHandle(
        sourceNode,
        sourceHandle,
        sourceMetadata
      );
      const targetHandleMetadata = findInputHandle(
        targetNode,
        targetHandle,
        targetMetadata
      );
      const isDynamicProperty =
        targetNode.data.dynamic_properties[targetHandle] !== undefined;

      if (!sourceHandleMetadata) {
        console.warn(`Invalid source handle. Source: ${sourceHandle}`);
        return;
      }

      if (!targetHandleMetadata && !isDynamicProperty) {
        console.warn(`Invalid target handle. Target: ${targetHandle}`);
        return;
      }

      if (
        isConnectable(
          sourceHandleMetadata.type,
          targetHandleMetadata?.type || {
            type: "any",
            optional: false,
            type_args: [],
            type_name: "any"
          },
          true
        )
      ) {
        if (
          wouldCreateCycle(edges, source, target, {
            targetHandle,
            nodeTypeOf: (id) => findNode(id)?.type
          })
        ) {
          addNotification({
            type: "warning",
            alert: true,
            content: "Cannot create a cyclic connection"
          });
          return;
        }
        connectionCreated.current = true;
        const connectionWithClassName = {
          ...connection,
          className: Slugify(sourceHandleMetadata.type.type || "")
        };
        onConnect(connectionWithClassName);
      } else {
        addNotification({
          type: "warning",
          alert: true,
          content: "Cannot connect these types"
        });
      }
    },
    [findNode, getMetadata, onConnect, addNotification, edges]
  );

  const openHandleSelectionMenu = useCallback(
    (
      event: MouseEvent,
      anchorNodeId: string,
      options: ConnectionMatchOption[]
    ) => {
      if (!options.length) {
        return false;
      }

      const payload: ConnectionMatchMenuPayload = {
        options,
        onSelect: (option) => {
          handleOnConnect(option.connection);
        }
      };

      openContextMenu(
        "connection-match-menu",
        anchorNodeId,
        event.clientX,
        event.clientY,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        payload
      );
      connectionCreated.current = true;
      setConnectionAttempted(false);
      endConnecting();
      return true;
    },
    [openContextMenu, handleOnConnect, setConnectionAttempted, endConnecting]
  );

  const onConnectEnd: OnConnectEnd = useCallback(
    (event, connectionState) => {
      const resetConnectingState = (): void => {
        connectionCreated.current = true;
        setConnectionAttempted(false);
        endConnecting();
      };

      // Only handle mouse events, not touch events
      // Note: In tests, event may be a mock object that doesn't inherit from MouseEvent
      if (event instanceof TouchEvent) {
        return;
      }

      const { connectDirection, connectNodeId, connectHandleId, connectType } =
        useConnectionStore.getState();
      if (!connectNodeId || !connectHandleId) {
        return;
      }
      // Missing connectType (e.g. drag from Image Editor layer_in_* before handleUtils
      // knew about instance dynamic_inputs) used to return here without endConnecting —
      // leaving connectable-handle highlight stuck until reload.
      if (!connectType) {
        resetConnectingState();
        return;
      }
      const connectNode = findNode(connectNodeId);
      if (!connectNode) {
        resetConnectingState();
        return;
      }

      const target = event.target;
      if (!isElementTarget(target)) {
        resetConnectingState();
        return;
      }
      const htmlTarget = target;
      const targetIsGroup = findClassNameinElementOrParents(
        htmlTarget,
        "loop-node"
      );
      const targetIsPane = htmlTarget.classList.contains("react-flow__pane");
      const targetIsNode =
        htmlTarget.closest(".react-flow__node") !== null &&
        !targetIsGroup &&
        !targetIsPane;

      // Released on a handle that isValidConnection rejected (wrong type, a
      // cycle): report it instead of auto-connecting to another handle.
      const droppedOnHandle =
        htmlTarget.closest(".react-flow__handle") !== null;
      const toHandle = connectionState?.toHandle;
      const isOwnHandle =
        toHandle?.nodeId === connectNodeId && toHandle?.id === connectHandleId;
      if (
        !connectionCreated.current &&
        droppedOnHandle &&
        toHandle &&
        !isOwnHandle &&
        connectionState.isValid === false
      ) {
        addNotification({
          type: "warning",
          alert: true,
          content: "Cannot connect these handles"
        });
        resetConnectingState();
        return;
      }

      // targetIsNode: try to auto-connect or create dynamic property
      if (!connectionCreated.current && targetIsNode) {
        // SAFETY: ".react-flow__node" selects the HTMLElement wrapper ReactFlow renders.
        const closestNode = htmlTarget.closest(".react-flow__node") as HTMLElement | null;
        const nodeId = closestNode?.dataset.id;
        if (!nodeId) {
          resetConnectingState();
          return;
        }
        const node = findNode(nodeId);
        if (!node) {
          resetConnectingState();
          return;
        }

        const nodeMetadata = getMetadata(node.type || "");
        if (!nodeMetadata) {
          console.warn(`Metadata for node type ${node.type} not found`);
          resetConnectingState();
          return;
        }

        // Create a dynamic input named after the upstream node and connect the
        // dropped edge to it.
        const createDynamicInputFromConnection = (): void => {
          const sourceNodeName =
            connectNode.data?.title ||
            connectNode.type?.split(".").pop() ||
            connectHandleId ||
            "";
          const dynamicProps = node.data?.dynamic_properties || {};

          // Find a unique name if the property already exists
          let propertyName = sourceNodeName;
          let counter = 1;
          // New slots default to "", 0, false or null, so test for the key,
          // not the value.
          // Static property names are taken too: a slot named like one
          // would replace its value when the node runs.
          const staticNames = new Set(
            nodeMetadata.properties.map((property) => property.name)
          );
          const declared = node.data?.dynamic_inputs ?? {};
          while (
            Object.hasOwn(dynamicProps, propertyName) ||
            Object.hasOwn(declared, propertyName) ||
            staticNames.has(propertyName)
          ) {
            propertyName = `${sourceNodeName}_${counter}`;
            counter++;
          }

          // The slot and its wire are one undo step, and a wire the graph
          // rejects (a cycle, a type mismatch) takes its new slot with it.
          const previousSlots = {
            dynamic_properties: node.data?.dynamic_properties,
            dynamic_inputs: node.data?.dynamic_inputs
          };
          runAsOneUndoEntry(nodeStore, () => {
            updateNodeData(
              nodeId,
              dynamicInputSlotPatch(node.data ?? {}, propertyName, connectType)
            );
            // handleOnConnect derives the edge className from the source handle.
            handleOnConnect({
              source: connectNodeId || "",
              sourceHandle: connectHandleId || "",
              target: nodeId,
              targetHandle: propertyName
            });
            if (!hasEdgeInto(nodeId, propertyName)) {
              updateNodeData(nodeId, previousSlots, { quiet: true });
            }
          });
        };

        // Explicit drop on the "+ Add another variable / input" button
        // (DynamicInputButton): always create a NEW dynamic input named after
        // the upstream node, instead of auto-binding to an existing handle the
        // way a node-body drop would.
        const droppedOnAddDynamicInputButton =
          htmlTarget.closest(".dynamic-input-button") !== null;
        if (
          droppedOnAddDynamicInputButton &&
          nodeMetadata.supports_dynamic_inputs &&
          connectDirection === "source" &&
          !isDynamicSchemaNodeType(node.type)
        ) {
          createDynamicInputFromConnection();
          endConnecting();
          return;
        }

        if (
          nodeMetadata.supports_dynamic_outputs &&
          connectDirection === "target"
        ) {
          const sourceNodeType = connectNode.type?.split(".").pop();
          const dynamicOutputs = node.data?.dynamic_outputs || {};
          const baseHandle = sourceNodeType || connectHandleId || "";
          let sourceHandle = baseHandle;
          let counter = 1;
          while (sourceHandle in dynamicOutputs) {
            sourceHandle = `${baseHandle}_${counter}`;
            counter++;
          }
          const dynamicOutput = {
            type: connectType?.type || "",
            optional: false,
            type_args: [],
            type_name: ""
          };
          const newConnection = {
            source: nodeId,
            sourceHandle: sourceHandle,
            target: connectNodeId || "",
            targetHandle: connectHandleId || "",
            className: Slugify(connectType?.type || "")
          };
          // As for a new input: one undo step, and no orphan output when the
          // wire is rejected.
          const previousOutputs = node.data?.dynamic_outputs;
          runAsOneUndoEntry(nodeStore, () => {
            updateNodeData(nodeId, {
              dynamic_outputs: {
                ...dynamicOutputs,
                [sourceHandle]: dynamicOutput
              }
            });
            onConnect(newConnection);
            const connected = nodeStore
              .getState()
              .edges.some(
                (edge) =>
                  edge.source === nodeId && edge.sourceHandle === sourceHandle
              );
            if (!connected) {
              updateNodeData(
                nodeId,
                { dynamic_outputs: previousOutputs },
                { quiet: true }
              );
            }
          });
          endConnecting();
          return;
        }


        // Auto-connect for reroute nodes regardless of drop location
        if (nodeMetadata.node_type === REROUTE_NODE_TYPE) {
          if (connectDirection === "source") {
            const rerouteConnection: Connection = {
              source: connectNodeId || "",
              sourceHandle: connectHandleId || "",
              target: nodeId,
              targetHandle: REROUTE_INPUT_HANDLE
            };
            handleOnConnect(rerouteConnection);
            endConnecting();
            return;
          }

          if (connectDirection === "target") {
            const rerouteConnection: Connection = {
              source: nodeId,
              sourceHandle: REROUTE_OUTPUT_HANDLE,
              target: connectNodeId || "",
              targetHandle: connectHandleId || ""
            };
            handleOnConnect(rerouteConnection);
            endConnecting();
            return;
          }
        }

        // Allow preview nodes to auto-connect drops anywhere on the node body
        if (
          nodeMetadata.node_type === PREVIEW_NODE_TYPE &&
          connectDirection === "source"
        ) {
          const previewConnection: Connection = {
            source: connectNodeId || "",
            sourceHandle: connectHandleId || "",
            target: nodeId,
            targetHandle: PREVIEW_VALUE_HANDLE
          };
          handleOnConnect(previewConnection);
          endConnecting();
          return;
        }

        // Auto-create control edge when dragging from an Agent's control handle onto a node body
        if (
          connectDirection === "source" &&
          connectHandleId === CONTROL_HANDLE_ID
        ) {
          const controlConnection: Connection = {
            source: connectNodeId || "",
            sourceHandle: connectHandleId || "",
            target: nodeId,
            targetHandle: CONTROL_HANDLE_ID
          };
          handleOnConnect(controlConnection);
          endConnecting();
          return;
        }

        // Generic fallback: pick compatible handle(s)
        if (connectType) {
          if (connectDirection === "source") {
            const allInputs = getAllInputHandles(node, nodeMetadata);
            const matchingInputs = allInputs.filter(
              (handle) => isConnectable(connectType, handle.type, true)
            );

            if (matchingInputs.length === 1) {
              const matchingInput = matchingInputs[0];
              const autoConnection: Connection = {
                source: connectNodeId || "",
                sourceHandle: connectHandleId || "",
                target: nodeId,
                targetHandle: matchingInput.name
              };
              handleOnConnect(autoConnection);
              endConnecting();
              return;
            }

            if (matchingInputs.length > 1) {
              const options: ConnectionMatchOption[] = matchingInputs.map(
                (handle) => ({
                  id: handle.name,
                  label: handle.name,
                  typeLabel: typeToString(handle.type),
                  connection: {
                    source: connectNodeId || "",
                    sourceHandle: connectHandleId || "",
                    target: nodeId,
                    targetHandle: handle.name
                  }
                })
              );
              if (openHandleSelectionMenu(event, nodeId, options)) {
                return;
              }
            }
          } else if (connectDirection === "target") {
            const allOutputs = getAllOutputHandles(node, nodeMetadata);
            const matchingOutputs = allOutputs.filter(
              (handle) => isConnectable(handle.type, connectType, true)
            );

            if (matchingOutputs.length === 1) {
              const matchingOutput = matchingOutputs[0];
              const autoConnection: Connection = {
                source: nodeId,
                sourceHandle: matchingOutput.name,
                target: connectNodeId || "",
                targetHandle: connectHandleId || ""
              };
              handleOnConnect(autoConnection);
              endConnecting();
              return;
            }

            if (matchingOutputs.length > 1) {
              const options: ConnectionMatchOption[] = matchingOutputs.map(
                (handle) => ({
                  id: handle.name,
                  label: handle.name,
                  typeLabel: typeToString(handle.type),
                  connection: {
                    source: nodeId,
                    sourceHandle: handle.name,
                    target: connectNodeId || "",
                    targetHandle: connectHandleId || ""
                  }
                })
              );
              if (openHandleSelectionMenu(event, nodeId, options)) {
                return;
              }
            }
          }
        }

        // Handle dynamic properties case (if no auto-connection was possible)
        // Note: For FAL nodes, we only want inputs derived from the schema, so we skip manual creation.
        if (
          nodeMetadata.supports_dynamic_inputs &&
          connectDirection === "source" &&
          !isDynamicSchemaNodeType(node.type)
        ) {
          createDynamicInputFromConnection();
          endConnecting();
          return;
        }
      }

      // Click on handle without dragging: target is the handle itself
      const targetIsHandle =
        htmlTarget.classList.contains("react-flow__handle") ||
        htmlTarget.closest(".react-flow__handle") !== null;

      // Open context menu when releasing on pane, group, or clicking a handle in place
      const { isReconnecting } = useConnectionStore.getState();
      if (
        !connectionCreated.current &&
        !isReconnecting &&
        (targetIsPane || targetIsGroup || targetIsHandle)
      ) {
        const dropPosition = {
          x: event.clientX,
          y: event.clientY
        };
        if (connectDirection === "source") {
          openContextMenu(
            "output-context-menu",
            connectNodeId || "",
            event.clientX + 25,
            event.clientY - 50,
            "react-flow__pane",
            connectType ?? undefined,
            connectHandleId || "",
            undefined,
            undefined,
            { dropPosition }
          );
        }
        if (connectDirection === "target") {
          // Get min/max/default from ConnectionStore before it gets reset
          const { connectMin, connectMax, connectDefault } =
            useConnectionStore.getState();
          openContextMenu(
            "input-context-menu",
            connectNodeId || "",
            event.clientX + 25,
            event.clientY - 50,
            "react-flow__pane",
            connectType ?? undefined,
            connectHandleId || "",
            undefined,
            undefined,
            {
              connectMin,
              connectMax,
              connectDefault,
              dropPosition
            } // Pass min/max/default through payload
          );
        }
      }
      connectionCreated.current = true;
      setConnectionAttempted(false);

      endConnecting();
    },
    [
      setConnectionAttempted,
      endConnecting,
      findNode,
      getMetadata,
      handleOnConnect,
      openContextMenu,
      updateNodeData,
      onConnect,
      openHandleSelectionMenu,
      addNotification,
      nodeStore,
      hasEdgeInto
    ]
  );

  return { handleOnConnect, onConnectStart, onConnectEnd, connecting };
}
