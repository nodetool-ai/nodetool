import React, { memo, useMemo } from "react";
import { Box, FlexColumn } from "../../ui_primitives";
import { NodeInputs } from "../NodeInputs";
import { NodeOutputs } from "../NodeOutputs";
import NodeProgress from "../NodeProgress";
import { AppLoader } from "./AppLoader";
import type { NodeMetadata } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import "./AppNodeContent.css";

/** Stored by the loader; the node body shows the app picker instead. */
const HIDDEN_PROPERTIES = new Set(["app_id", "app_json"]);

interface AppNodeContentProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  status?: string;
  workflowId: string;
}

/**
 * Body of the App node: the app picker, then one input per app input and one
 * output per app output. Ports come from the app, so they are not editable.
 */
export const AppNodeContent: React.FC<AppNodeContentProps> = memo(
  ({ id, nodeType, nodeMetadata, data, status, workflowId }) => {
    const visibleProperties = useMemo(
      () =>
        nodeMetadata.properties.filter((p) => !HIDDEN_PROPERTIES.has(p.name)),
      [nodeMetadata.properties]
    );

    return (
      <FlexColumn
        className="nt-web-app-node-content-38e86d-sx-1"
      >
        <AppLoader nodeId={id} data={data} />
        <FlexColumn
          className="app-node-inputs nt-web-app-node-content-38e86d-sx-2"
         
        >
          <NodeInputs
            id={id}
            nodeMetadata={nodeMetadata}
            layout={nodeMetadata.layout}
            properties={visibleProperties}
            nodeType={nodeType}
            data={data}
            showHandle={true}
            editableDynamicInputs={false}
          />
        </FlexColumn>
        <Box className="nt-web-app-node-content-38e86d-sx-3">
          <NodeOutputs id={id} outputs={nodeMetadata.outputs} />
        </Box>
        {status === "running" && (
          <NodeProgress id={id} workflowId={workflowId} />
        )}
      </FlexColumn>
    );
  }
);

AppNodeContent.displayName = "AppNodeContent";
