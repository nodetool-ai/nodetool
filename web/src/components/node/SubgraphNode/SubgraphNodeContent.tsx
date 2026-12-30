import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { AccountTreeIcon } from "@nodetool-ai/ui/icons";
import { Box, Caption, FlexColumn, FlexRow, ICON_SIZE, Tooltip } from "../../ui_primitives";
import { useNodes } from "../../../contexts/NodeContext";
import { useOpenSubgraph } from "../../../hooks/nodes/useOpenSubgraph";
import { NodeInputs } from "../NodeInputs";
import { NodeOutputs } from "../NodeOutputs";
import NodeProgress from "../NodeProgress";
import NodePropertyForm from "../NodePropertyForm";
import { useDynamicProperty } from "../../../hooks/nodes/useDynamicProperty";
import { SubgraphSync } from "./SubgraphSync";
import type { NodeMetadata } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import "./SubgraphNodeContent.css";

interface SubgraphNodeContentProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  status?: string;
  workflowId: string;
}

export const SubgraphNodeContent: React.FC<SubgraphNodeContentProps> = memo(
  ({ id, nodeType, nodeMetadata, data, status, workflowId }) => {
    const { t } = useTranslation();
    const { handleAddProperty } = useDynamicProperty(
      id,
      data.dynamic_properties
    );

    const innerGraph = data.properties?.graph as
      | { nodes?: unknown[]; edges?: unknown[] }
      | undefined;
    const innerNodeCount = Array.isArray(innerGraph?.nodes)
      ? innerGraph.nodes.length
      : 0;

    // The canvas this node sits on, not `data.workflow_id` — that is only
    // stamped on nodes the store created, so a node loaded from a saved graph
    // would key its tab off "" and the tab strip would never find it.
    const canvasWorkflowId = useNodes((state) => state.workflow.id);
    const openSubgraph = useOpenSubgraph();
    const handleOpen = useCallback(() => {
      openSubgraph(canvasWorkflowId, id, data);
    }, [openSubgraph, canvasWorkflowId, id, data]);

    const visibleProperties = useMemo(
      () => nodeMetadata.properties.filter((p) => p.name !== "graph"),
      [nodeMetadata.properties]
    );

    return (
      <FlexColumn
        className="nt-web-subgraph-node-content-5d6481-sx-1"
      >
        <SubgraphSync nodeId={id} data={data} />
        <FlexColumn
          className="subgraph-node-inputs nt-web-subgraph-node-content-5d6481-sx-2"
         
        >
          <NodeInputs
            id={id}
            nodeMetadata={nodeMetadata}
            layout={nodeMetadata.layout}
            properties={visibleProperties}
            nodeType={nodeType}
            data={data}
            showHandle={true}
            editableDynamicInputs={true}
          />
        </FlexColumn>
        {nodeMetadata.supports_dynamic_outputs && (
          <NodePropertyForm
            id={id}
            isDynamic={false}
            supportsDynamicOutputs={nodeMetadata.supports_dynamic_outputs}
            dynamicOutputs={data.dynamic_outputs || {}}
            onAddProperty={handleAddProperty}
            nodeType={nodeType}
          />
        )}
        <Box className="nt-web-subgraph-node-content-5d6481-sx-3">
          <NodeOutputs id={id} outputs={nodeMetadata.outputs} />
        </Box>
        {status === "running" && (
          <NodeProgress id={id} workflowId={workflowId} />
        )}
        <Tooltip title={t("i18n-next82.node.subgraph.openTooltip")} describeChild>
          <Box
            component="button"
            type="button"
            className="nodrag nopan nt-web-subgraph-node-content-5d6481-sx-4"
            onClick={handleOpen}
           
          >
            <FlexRow gap={0.5} align="center">
              <AccountTreeIcon size="xs" />
              <Caption>{t("i18n-next82.node.subgraph.openLabel")}</Caption>
            </FlexRow>
            <Caption>
              {innerNodeCount === 0
                ? t("i18n-next82.node.subgraph.empty")
                : t("i18n-next82.node.subgraph.innerNodes", {
                    count: innerNodeCount
                  })}
            </Caption>
          </Box>
        </Tooltip>
      </FlexColumn>
    );
  }
);

SubgraphNodeContent.displayName = "SubgraphNodeContent";
