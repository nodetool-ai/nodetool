import { NodeResizer as ReactFlowNodeResizer } from "@xyflow/react";
import { Box } from "../ui_primitives";
import { memo } from "react";
import { useUndoGroup } from "../../hooks/useUndoGroup";
import "./NodeResizer.css";

interface NodeResizerProps {
  minWidth: number;
  minHeight: number;
}

const NodeResizer: React.FC<NodeResizerProps> = memo(function NodeResizer({ minWidth, minHeight }) {
  const resizeUndoGroup = useUndoGroup();
  return (
    <Box className="node-resizer nt-web-node-resizer-bf5a7e-styles">
      <ReactFlowNodeResizer
        minWidth={minWidth}
        minHeight={minHeight}
        onResizeStart={resizeUndoGroup.beginGesture}
        onResizeEnd={resizeUndoGroup.end}
      />
    </Box>
  );
});

export default NodeResizer;
