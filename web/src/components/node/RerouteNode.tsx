import { memo, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { NodeProps, Handle, Position } from "@xyflow/react";
import type { NodeStoreState } from "../../stores/NodeStore";
import { NodeData } from "../../stores/NodeData";
import isEqual from "../../utils/isEqual";
import { Tooltip, Container } from "../ui_primitives";
import useMetadataStore from "../../stores/MetadataStore";
import { useNodes } from "../../contexts/NodeContext";
import { DATA_TYPES } from "../../config/data_types";
import { findOutputHandle } from "../../utils/handleUtils";
import { useSyncEdgeSelection } from "../../hooks/nodes/useSyncEdgeSelection";
import { edgesTargeting } from "../../hooks/nodes/edgeIndex";
import { TOOLTIP_DESCRIPTION_DELAY } from "../../config/constants";
import "./RerouteNode.css";

interface RerouteNodeProps extends NodeProps {
  data: NodeData;
  id: string;
}

const RerouteNode: React.FC<RerouteNodeProps> = (props) => {
  const { t } = useTranslation();
  const { selected, id, data } = props;
  const [isEditing, setIsEditing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const updateNodeData = useNodes((state) => state.updateNodeData);

  const title = data.title || "";

  const commitTitle = useCallback(
    (value: string) => {
      if (value !== title) {
        updateNodeData(id, { title: value });
      }
      setIsEditing(false);
    },
    [id, title, updateNodeData]
  );

  const handleDoubleClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setIsEditing(true);
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        commitTitle(e.currentTarget.value);
      } else if (e.key === "Escape") {
        setIsEditing(false);
      }
    },
    [commitTitle]
  );

  const handleBlur = useCallback(
    (e: React.FocusEvent<HTMLInputElement>) => {
      commitTitle(e.currentTarget.value);
    },
    [commitTitle]
  );

  const upstreamConnectionSelector = useMemo(() => {
    let lastSourceType: string | undefined;
    let lastSourceDynamicOutputs: Record<string, unknown> | undefined;
    let lastSourceHandle: string | null | undefined;
    let lastResult: { sourceType: string | undefined; sourceData: NodeData; sourceHandle: string | null | undefined } | null = null;
    return (state: NodeStoreState) => {
      const incoming = edgesTargeting(state.edges, id).find(
        (e) => e.targetHandle === "input_value"
      );
      if (!incoming) {
        if (lastResult === null) return lastResult;
        lastResult = null;
        return lastResult;
      }
      const sourceNode = state.findNode(incoming.source);
      if (!sourceNode) {
        if (lastResult === null) return lastResult;
        lastResult = null;
        return lastResult;
      }
      if (
        lastResult !== null &&
        sourceNode.type === lastSourceType &&
        sourceNode.data.dynamic_outputs === lastSourceDynamicOutputs &&
        incoming.sourceHandle === lastSourceHandle
      ) {
        return lastResult;
      }
      lastSourceType = sourceNode.type;
      lastSourceDynamicOutputs = sourceNode.data.dynamic_outputs;
      lastSourceHandle = incoming.sourceHandle;
      lastResult = {
        sourceType: sourceNode.type,
        sourceData: sourceNode.data,
        sourceHandle: incoming.sourceHandle
      };
      return lastResult;
    };
  }, [id]);
  const upstreamConnection = useNodes(upstreamConnectionSelector);

  const { slug: upstreamSlug, color: upstreamColor } = useMemo(() => {
    const anyType = DATA_TYPES.find((dt) => dt.slug === "any");
    const fallback = {
      slug: anyType?.slug || "any",
      color: anyType?.color || "#888"
    };

    if (!upstreamConnection) {
      return fallback;
    }

    const { sourceType, sourceData, sourceHandle } = upstreamConnection;

    const sourceMeta = useMetadataStore
      .getState()
      .getMetadata(sourceType || "");
    if (!sourceMeta) {
      return fallback;
    }

    const sourceNode = { type: sourceType, data: sourceData, id: "", position: { x: 0, y: 0 } } as import("@xyflow/react").Node<NodeData>;

    const outHandle = findOutputHandle(
      sourceNode,
      sourceHandle || "",
      sourceMeta
    );
    const typeStr = outHandle?.type?.type;
    const match = DATA_TYPES.find(
      (dt) => dt.value === typeStr || dt.name === typeStr || dt.slug === typeStr
    );
    if (match) {
      return { slug: match.slug, color: match.color };
    }
    return fallback;
  }, [upstreamConnection]);

  useSyncEdgeSelection(id, Boolean(selected));

  const handleStyle = useMemo<React.CSSProperties>(() => ({
    top: "50%",
    backgroundColor: upstreamColor
  }), [upstreamColor]);

  return (
    <Tooltip
      title={t("i18n-next66.node.rerouteNode.addLabelTooltip")}
      delay={TOOLTIP_DESCRIPTION_DELAY}
      placement="top"
    >
      <Container
        className={`nt-web-reroute-node node-drag-handle node-body reroute-node ${
          selected ? "selected" : ""
        }`}
        onDoubleClick={handleDoubleClick}
      >
        <Handle
          id="input_value"
          type="target"
          position={Position.Left}
          className={upstreamSlug}
          style={handleStyle}
        />
        <Handle
          id="output"
          type="source"
          position={Position.Right}
          className={upstreamSlug}
          style={handleStyle}
        />

        {(isEditing || title) && (
          <div className="nt-web-reroute-node-title">
            {isEditing ? (
              <input
                ref={inputRef}
                defaultValue={title}
                autoFocus
                aria-label={t("i18n-next66.node.rerouteNode.label")}
                placeholder={t("i18n-next66.node.rerouteNode.label")}
                onKeyDown={handleKeyDown}
                onBlur={handleBlur}
              />
            ) : (
              <span>{title}</span>
            )}
          </div>
        )}
      </Container>
    </Tooltip>
  );
};

export default memo(RerouteNode, isEqual);
