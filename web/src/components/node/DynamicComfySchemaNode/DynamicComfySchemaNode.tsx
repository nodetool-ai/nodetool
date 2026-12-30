import React, { memo, useMemo } from "react";
import { Node, NodeProps } from "@xyflow/react";
import { useTheme } from "@mui/material/styles";
import { FlexColumn, Box } from "../../ui_primitives";
import { NodeData } from "../../../stores/NodeData";
import { NodeHeader } from "../NodeHeader";
import { NodeErrors } from "../NodeErrors";
import NodeStatus from "../NodeStatus";
import NodeResizeHandle from "../NodeResizeHandle";
import NodeSelectionToolbar from "../NodeSelectionToolbar";
import NodeExecutionTime from "../NodeExecutionTime";
import RequiredSettingsWarning from "../RequiredSettingsWarning";
import useMetadataStore from "../../../stores/MetadataStore";
import { useNodeStatus } from "../../../hooks/nodes/useNodeExecState";
import { useNodeFocusStore } from "../../../stores/NodeFocusStore";
import { DynamicComfySchemaContent } from "./DynamicComfySchemaContent";
import { ComfyWorkflowLoader } from "./ComfyWorkflowLoader";
import "./DynamicComfySchemaNode.css";

/** ComfyUI node accent. */
const COMFY_HEADER_COLOR = "#1F9E89";

/**
 * Dedicated React Flow node for the schema-driven lib.comfy runners
 * (RunWorkflow, RunWorkflowOnCloud). Provides workflow loading (paste / drop)
 * and renders typed inputs/outputs derived from the loaded ComfyUI workflow.
 * Runner-specific static props stay in the Inspector.
 */
const DynamicComfySchemaNode: React.FC<NodeProps<Node<NodeData>>> = (props) => {
  const theme = useTheme();
  const { id, type, data, selected, parentId, dragging } = props;
  const { workflow_id } = data;
  const isFocused = useNodeFocusStore((state) => state.focusedNodeId === id);
  const hasParent = Boolean(parentId);

  const metadata = useMetadataStore((state) => state.getMetadata(type));
  const statusRaw = useNodeStatus(workflow_id, id);
  const statusValue =
    statusRaw && typeof statusRaw !== "object" ? statusRaw : undefined;

  const nodeType = useMemo(
    () => ({
      isConstantNode: type.startsWith("nodetool.constant"),
      isOutputNode: false
    }),
    [type]
  );

  if (!metadata) {
    return null;
  }

  return (
    <FlexColumn
      className="dynamic-comfy-schema-node nt-web-dynamic-comfy-schema-node-a994ae-sx-1"
      fullHeight
      sx={{ border: `1px solid ${COMFY_HEADER_COLOR}40`, borderRadius: theme.rounded.node, backgroundColor: theme.vars.palette.c_node_bg, boxShadow: selected
          ? `0 0 0 2px ${COMFY_HEADER_COLOR}, 0 1px 10px rgba(0,0,0,0.5)`
          : isFocused
            ? `0 0 0 2px ${theme.vars.palette.warning.main}`
            : "none", outline: isFocused
          ? `2px dashed ${theme.vars.palette.warning.main}`
          : "none", outlineOffset: "-2px", "--node-primary-color": COMFY_HEADER_COLOR }}
    >
      {selected && (
        <NodeSelectionToolbar
          id={id}
          selected={selected}
          dragging={dragging}
        />
      )}
      <NodeResizeHandle
        minWidth={180}
        minHeight={150}
        nodeId={id}
        contentAware
      />
      <Box className="nt-web-dynamic-comfy-schema-node-a994ae-sx-2">
        <NodeHeader
          id={id}
          selected={selected}
          data={data}
          backgroundColor={COMFY_HEADER_COLOR}
          metadataTitle={metadata.title || "Run ComfyUI Workflow"}
          hasParent={hasParent}
          iconType={metadata?.outputs?.[0]?.type?.type}
          iconBaseColor={COMFY_HEADER_COLOR}
          workflowId={workflow_id}
        />
        <Box
          className="nt-web-dynamic-comfy-schema-node-a994ae-sx-3"
        >
          <ComfyWorkflowLoader nodeId={id} data={data} />
        </Box>
      </Box>
      <NodeErrors id={id} workflow_id={workflow_id} />
      <RequiredSettingsWarning nodeType={type} />
      <NodeStatus status={statusValue} />
      <NodeExecutionTime
        nodeId={id}
        workflowId={workflow_id}
        status={statusValue}
      />
      <FlexColumn
        className="node-content-container nt-web-dynamic-comfy-schema-node-a994ae-sx-4"
        fullWidth
       
      >
        <DynamicComfySchemaContent
          id={id}
          nodeType={type}
          nodeMetadata={metadata}
          isConstantNode={nodeType.isConstantNode}
          isOutputNode={nodeType.isOutputNode}
          data={data}
          status={statusValue}
          workflowId={workflow_id}
        />
      </FlexColumn>
    </FlexColumn>
  );
};

export default memo(DynamicComfySchemaNode);
