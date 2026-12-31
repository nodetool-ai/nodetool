import React, { memo, useMemo } from "react";
import type { NodeMetadata } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import { FlexColumn, GAP, PADDING } from "../../ui_primitives";
import { NodeInputs } from "../../node/NodeInputs";
import { NodeOutputs } from "../../node/NodeOutputs";
import OutputRenderer from "../../node/OutputRenderer";
import NodeProgress from "../../node/NodeProgress";
import "./ConstantTimelineBody.css";

export { CONSTANT_TIMELINE_NODE_TYPE } from "./bespokeNodeTypes";

/** True once a timeline is linked. The value field draws the empty hint. */
const hasTimeline = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { id?: unknown }).id === "string" &&
  (value as { id: string }).id !== "";

interface ConstantTimelineBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const ConstantTimelineBody: React.FC<ConstantTimelineBodyProps> = ({
  id,
  nodeType,
  nodeMetadata,
  data,
  workflowId,
  status,
  isOutputNode
}) => {
  const value = data.properties?.value;
  const valueProperty = useMemo(
    () => nodeMetadata.properties?.find((property) => property.name === "value"),
    [nodeMetadata.properties]
  );
  const valueProperties = useMemo(
    () => (valueProperty ? [valueProperty] : []),
    [valueProperty]
  );

  return (
    <FlexColumn
     
      className="constant-timeline-body nt-web-constant-timeline-body-f2562e-body-styles"
      data-bespoke-body="ConstantTimeline"
      fullWidth
      fullHeight
      padding={PADDING.compact}
      gap={GAP.tight}
    >
      <FlexColumn className="constant-timeline-body__preview" fullWidth>
        {hasTimeline(value) && (
          <OutputRenderer value={value} showTextActions={false} />
        )}
      </FlexColumn>
      {valueProperties.length > 0 && (
        <FlexColumn className="constant-timeline-body__fields" fullWidth>
          <NodeInputs
            id={id}
            nodeMetadata={nodeMetadata}
            nodeType={nodeType}
            data={data}
            properties={valueProperties}
            showHandle={false}
          />
        </FlexColumn>
      )}
      {!isOutputNode && <NodeOutputs id={id} outputs={nodeMetadata.outputs} />}
      {status === "running" && <NodeProgress id={id} workflowId={workflowId} />}
    </FlexColumn>
  );
};

export default memo(ConstantTimelineBody);
