import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { Text, Caption, FlexColumn, Box } from "../../ui_primitives";
import { NodeInputs } from "../NodeInputs";
import { NodeOutputs } from "../NodeOutputs";
import NodeProgress from "../NodeProgress";
import type { NodeMetadata } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import "./DynamicReplicateContent.css";

interface DynamicReplicateContentProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  isConstantNode: boolean;
  isOutputNode: boolean;
  data: NodeData;
  status?: string;
  workflowId: string;
  result?: unknown;
}

export const DynamicReplicateContent: React.FC<DynamicReplicateContentProps> =
  memo(
    ({
      id,
      nodeType,
      nodeMetadata,
      isConstantNode,
      isOutputNode,
      data,
      status,
      workflowId
    }) => {
      const { t } = useTranslation();
      const hasModel =
        data.dynamic_inputs && Object.keys(data.dynamic_inputs).length > 0;

      return (
        <FlexColumn
          fullWidth
          fullHeight
          className="nt-web-dynamic-replicate-content-6d3439-sx-1"
        >
          {!hasModel && (
            <Box className="nt-web-dynamic-replicate-content-6d3439-sx-2">
              <Text size="small" color="secondary">
                {t(
                  "i18n-next78.nodeEditor.dynamicSchema.replicate.description"
                )}
              </Text>
              <Caption component="p">
                {t(
                  "i18n-next78.nodeEditor.dynamicSchema.replicate.instructions"
                )}
              </Caption>
            </Box>
          )}
          <FlexColumn
            className="dynamic-replicate-inputs nt-web-dynamic-replicate-content-6d3439-sx-3"
           
          >
            <NodeInputs
              id={id}
              nodeMetadata={nodeMetadata}
              layout={nodeMetadata.layout}
              properties={nodeMetadata.properties}
              nodeType={nodeType}
              data={data}
              showHandle={!isConstantNode}
            />
          </FlexColumn>
          {!isOutputNode && (
            <Box className="nt-web-dynamic-replicate-content-6d3439-sx-4">
              <NodeOutputs
                id={id}
                outputs={nodeMetadata.outputs}
              />
            </Box>
          )}
          {status === "running" && (
            <NodeProgress id={id} workflowId={workflowId} />
          )}
          <Box
            className="nt-web-dynamic-replicate-content-6d3439-sx-5"
          >
            <Caption>
              replicate
              {data.model_id && <> &middot; {data.model_id}</>}
            </Caption>
          </Box>
        </FlexColumn>
      );
    }
  );

DynamicReplicateContent.displayName = "DynamicReplicateContent";
