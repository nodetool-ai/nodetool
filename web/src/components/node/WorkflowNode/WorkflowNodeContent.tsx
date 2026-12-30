import React, { memo } from "react";
import { Caption, FlexColumn, Box } from "../../ui_primitives";
import { NodeInputs } from "../NodeInputs";
import { NodeOutputs } from "../NodeOutputs";
import NodeProgress from "../NodeProgress";
import NodePropertyForm from "../NodePropertyForm";
import { useDynamicProperty } from "../../../hooks/nodes/useDynamicProperty";
import { WorkflowLoader } from "./WorkflowLoader";
import type { NodeMetadata } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import "./WorkflowNodeContent.css";

interface WorkflowNodeContentProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  status?: string;
  workflowId: string;
}

/**
 * Custom content for the WorkflowNode.
 * Shows a workflow selector plus dynamic inputs/outputs derived from
 * the selected workflow's input and output nodes.
 */
export const WorkflowNodeContent: React.FC<WorkflowNodeContentProps> = memo(
  ({
    id,
    nodeType,
    nodeMetadata,
    data,
    status,
    workflowId
  }) => {
    const { handleAddProperty } = useDynamicProperty(
      id,
      data.dynamic_properties
    );

    return (
      <FlexColumn
        fullWidth
        fullHeight
        className="nt-web-workflow-node-content-fd2790-sx-1"
      >
        <WorkflowLoader nodeId={id} data={data} />
        <FlexColumn
          className="workflow-node-inputs nt-web-workflow-node-content-fd2790-sx-2"
         
        >
          <NodeInputs
            id={id}
            nodeMetadata={nodeMetadata}
            layout={nodeMetadata.layout}
            properties={nodeMetadata.properties}
            nodeType={nodeType}
            data={data}
            showHandle={true}
            editableDynamicInputs={false}
          />
        </FlexColumn>
        {(nodeMetadata.supports_dynamic_inputs ||
          nodeMetadata.supports_dynamic_outputs) && (
            <NodePropertyForm
              id={id}
              isDynamic={nodeMetadata.supports_dynamic_inputs}
              supportsDynamicOutputs={nodeMetadata.supports_dynamic_outputs}
              dynamicOutputs={data.dynamic_outputs || {}}
              onAddProperty={handleAddProperty}
              nodeType={nodeType}
            />
          )}
        <Box className="nt-web-workflow-node-content-fd2790-sx-3">
          <NodeOutputs
            id={id}
            outputs={nodeMetadata.outputs}
          />
        </Box>
        {status === "running" && (
          <NodeProgress id={id} workflowId={workflowId} />
        )}
        <Box
          className="nt-web-workflow-node-content-fd2790-sx-4"
        >
          <Caption />

        </Box>
      </FlexColumn>
    );
  }
);

WorkflowNodeContent.displayName = "WorkflowNodeContent";
