import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { Text, Caption, FlexColumn, Box } from "../../ui_primitives";
import { NodeInputs } from "../NodeInputs";
import { NodeOutputs } from "../NodeOutputs";
import NodeProgress from "../NodeProgress";
import type { NodeMetadata, Property } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import "./DynamicComfySchemaContent.css";

const EMPTY_PROPERTIES: Property[] = [];

interface DynamicComfySchemaContentProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  isConstantNode: boolean;
  isOutputNode: boolean;
  data: NodeData;
  status?: string;
  workflowId: string;
}

/**
 * Custom content for the Run ComfyUI Workflow node: typed inputs/outputs
 * derived from the loaded workflow, plus a hint when no workflow is loaded yet.
 */
export const DynamicComfySchemaContent: React.FC<DynamicComfySchemaContentProps> =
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
      const hasWorkflow =
        !!data.dynamic_inputs &&
        Object.keys(data.dynamic_inputs).length > 0;
      const hasOutputs =
        !!data.dynamic_outputs &&
        Object.keys(data.dynamic_outputs).length > 0;

      return (
        <FlexColumn
          fullWidth
          fullHeight
          className="nt-web-dynamic-comfy-schema-content-e7dbce-sx-1"
        >
          {!hasWorkflow && !hasOutputs && (
            <Box className="nt-web-dynamic-comfy-schema-content-e7dbce-sx-2">
              <Text size="small" color="secondary">
                {t("i18n-next78.nodeEditor.dynamicSchema.comfy.description")}
              </Text>
              <Caption component="p">
                {t("i18n-next78.nodeEditor.dynamicSchema.comfy.instructions")}
              </Caption>
            </Box>
          )}
          <FlexColumn
            className="dynamic-comfy-schema-inputs nt-web-dynamic-comfy-schema-content-e7dbce-sx-3"
           
          >
            {/* Static props differ per runner (the local node's `endpoint`,
                none on Cloud) and are
                managed via the loader and Inspector — not shown inline or as
                input handles. Only workflow-derived dynamic inputs render. */}
            <NodeInputs
              id={id}
              nodeMetadata={nodeMetadata}
              layout={nodeMetadata.layout}
              properties={EMPTY_PROPERTIES}
              nodeType={nodeType}
              data={data}
              showHandle={!isConstantNode}
            />
          </FlexColumn>
          {!isOutputNode && (
            <Box className="nt-web-dynamic-comfy-schema-content-e7dbce-sx-4">
              <NodeOutputs id={id} outputs={nodeMetadata.outputs} />
            </Box>
          )}
          {status === "running" && (
            <NodeProgress id={id} workflowId={workflowId} />
          )}
        </FlexColumn>
      );
    }
  );

DynamicComfySchemaContent.displayName = "DynamicComfySchemaContent";
