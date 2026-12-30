import { NodeResizeControl } from "@xyflow/react";
import type { OnResize } from "@xyflow/system";
import { KeyboardArrowDownIcon } from "@nodetool-ai/ui/icons";
import { Box } from "../ui_primitives";
import { memo } from "react";
import { useUndoGroup } from "../../hooks/useUndoGroup";
import MediaAspectResizeControl, {
  type ResizeCorner
} from "./MediaAspectResizeControl";
import MediaAutoFit from "./MediaAutoFit";
import "./NodeResizeHandle.css";

/** Upper bound shared with the edge resizer so the corner handle agrees with it. */
const MAX_NODE_WIDTH = 800;

const ASPECT_CORNERS: ResizeCorner[] = [
  "bottom-right",
  "bottom-left",
  "top-right",
  "top-left"
];

interface NodeResizeHandleProps {
  minWidth: number;
  minHeight: number;
  onResize?: OnResize;
  /** Lock the width/height ratio while dragging the handle. */
  keepAspectRatio?: boolean;
  /**
   * Keep the node's *media* (image / video) aspect ratio instead of the whole
   * node box, treating header/sliders/outputs as a fixed offset. Requires
   * `nodeId`. Falls back to a free resize when the node holds no media.
   */
  contentAware?: boolean;
  nodeId?: string;
  /** Override the resize upper bound (defaults to the shared node width cap). */
  maxWidth?: number;
}

const NodeResizeHandle: React.FC<NodeResizeHandleProps> = memo(function NodeResizeHandle({
  minWidth,
  minHeight,
  onResize,
  keepAspectRatio,
  contentAware,
  nodeId,
  maxWidth = MAX_NODE_WIDTH
}) {
  const resizeUndoGroup = useUndoGroup();

  if (contentAware && nodeId) {
    return (
      <>
        <MediaAutoFit nodeId={nodeId} minHeight={minHeight} />
        {ASPECT_CORNERS.map((corner) => (
          <MediaAspectResizeControl
            key={corner}
            corner={corner}
            nodeId={nodeId}
            minWidth={minWidth}
            minHeight={minHeight}
            maxWidth={maxWidth}
          />
        ))}
      </>
    );
  }

  return (
    <Box className="node-resize-handle nt-web-node-resize-handle-7bc23e-styles">
      <NodeResizeControl
        minWidth={minWidth}
        minHeight={minHeight}
        onResize={onResize}
        onResizeStart={resizeUndoGroup.beginGesture}
        onResizeEnd={resizeUndoGroup.end}
        keepAspectRatio={keepAspectRatio}
        // The handle box clips the control, so inverse-zoom scaling only crops
        // a larger arrow, yet it re-renders every node's handle per zoom step.
        autoScale={false}
      >
        <KeyboardArrowDownIcon />
      </NodeResizeControl>
    </Box>
  );
});

export default NodeResizeHandle;
