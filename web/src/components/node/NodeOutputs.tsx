import { memo, useMemo } from "react";
import isEqual from "../../utils/isEqual";

import NodeOutput from "./NodeOutput";
import { OutputSlot } from "../../stores/ApiTypes";
import { useNodes } from "../../contexts/NodeContext";
import { shallow } from "zustand/shallow";
import { inferredCodeOutputNames } from "../../utils/codeNodeHandles";
import { ANY_TYPE } from "../../utils/dynamicSlots";
import { isString } from "../../utils/typePredicates";
import "./NodeOutputs.css";

interface NodeOutputsProps {
  id: string;
  outputs: OutputSlot[];
}

const NodeOutputsImpl: React.FC<NodeOutputsProps> = ({
  id,
  outputs
}) => {
  const nodeSlice = useNodes(
    (state) => {
      const node = state.findNode(id);
      return {
        dynamicOutputs: node?.data?.dynamic_outputs,
        code: node?.data?.properties?.code,
        nodeType: node?.type
      };
    },
    shallow
  );

  const allOutputs: OutputSlot[] = useMemo(() => {
    const dyn = Object.entries(nodeSlice.dynamicOutputs || {}).map(
      ([name, type]) => ({ name, type, stream: false } as OutputSlot)
    );
    // A dynamic output supersedes a static one of the same name (e.g. a node
    // that re-types its `output` handle via `dynamic_outputs`), so the handle
    // isn't rendered twice.
    const dynNames = new Set(dyn.map((d) => d.name));
    const inferred = inferredCodeOutputNames(
      isString(nodeSlice.code) ? nodeSlice.code : "",
      nodeSlice.nodeType
    )
      .filter((name) => !dynNames.has(name))
      .map(
        (name) =>
          ({ name, type: { ...ANY_TYPE }, stream: false }) as OutputSlot
      );
    return [
      ...outputs.filter((o) => !dynNames.has(o.name)),
      ...dyn,
      ...inferred
    ];
  }, [outputs, nodeSlice]);

  if (allOutputs.length === 0) {
    return null;
  }

  return (
    <div className="output-handle-column">
      {allOutputs.map((output) => (
        <NodeOutput
          key={output.name}
          id={id}
          output={output}
        />
      ))}
    </div>
  );
};

const arePropsEqual = (
  prevProps: NodeOutputsProps,
  nextProps: NodeOutputsProps
) => {
  return (
    prevProps.id === nextProps.id &&
    isEqual(prevProps.outputs, nextProps.outputs)
  );
};

export const NodeOutputs = memo(NodeOutputsImpl, arePropsEqual);
NodeOutputs.displayName = "NodeOutputs";
export default NodeOutputs;
