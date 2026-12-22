/**
 * Relationship edges. Annotation arrows are drawn by the person and carry an
 * optional label. `derived_from` edges record history and appear only while a
 * related item is selected. Neither kind executes anything.
 */

import { memo, useEffect, useRef, useState } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  useInternalNode,
  type Edge,
  type EdgeProps,
  type InternalNode
} from "@xyflow/react";
import { useTheme } from "@mui/material/styles";

import { useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { arrowGeometry, type Rect } from "./layout";
import type { RelationshipType } from "./types";
import { BORDER_RADIUS, Box, SPACING, Text, Z_INDEX } from "../ui_primitives";

export type CanvasEdgeData = { kind: RelationshipType; label?: string };
export type CanvasEdge = Edge<CanvasEdgeData>;

const nodeRect = (node: InternalNode): Rect => ({
  x: node.internals.positionAbsolute.x,
  y: node.internals.positionAbsolute.y,
  width: node.measured.width ?? 0,
  height: node.measured.height ?? 0
});

const RelationshipEdgeView = ({
  id,
  source,
  target,
  data,
  selected,
  markerEnd
}: EdgeProps<CanvasEdge>): React.ReactElement | null => {
  const theme = useTheme();
  const store = useCreativeCanvasStoreApi();
  const sourceNode = useInternalNode(source);
  const targetNode = useInternalNode(target);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data?.label ?? "");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) {
      setDraft(data?.label ?? "");
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [editing, data?.label]);

  if (!sourceNode || !targetNode) {
    return null;
  }
  const history = data?.kind === "derived_from";
  const { start, control, end, label } = arrowGeometry(
    nodeRect(sourceNode),
    nodeRect(targetNode),
    history ? 0 : undefined
  );
  const path = `M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`;

  const stroke = history
    ? theme.vars.palette.text.secondary
    : selected
      ? theme.vars.palette.primary.main
      : theme.vars.palette.error.main;

  const commit = (): void => {
    setEditing(false);
    if (draft !== (data?.label ?? "")) {
      store.getState().updateRelationship(id, { label: draft || undefined });
    }
  };

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        interactionWidth={16}
        style={{
          stroke,
          strokeWidth: history ? 1.5 : 3,
          strokeDasharray: history ? "4 6" : undefined,
          strokeLinecap: "round",
          opacity: history ? 0.7 : 1
        }}
      />
      {(data?.label || editing || (selected && !history)) && (
        <EdgeLabelRenderer>
          <Box
            className="nodrag nopan"
            onDoubleClick={() => !history && setEditing(true)}
            sx={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${label.x}px, ${label.y}px)`,
              pointerEvents: "all",
              // The line is painted in its own raised layer.
              zIndex: Z_INDEX.dropdown,
              px: SPACING.sm,
              py: SPACING.micro,
              borderRadius: BORDER_RADIUS.sm,
              bgcolor: theme.vars.palette.background.paper,
              border: `1px solid ${history ? theme.vars.palette.divider : stroke}`,
              color:
                history || !data?.label
                  ? theme.vars.palette.text.secondary
                  : theme.vars.palette.text.primary
            }}
          >
            {editing ? (
              <Box
                component="input"
                ref={inputRef}
                value={draft}
                placeholder="Label"
                onChange={(event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.target.value)}
                onBlur={commit}
                onKeyDown={(event: React.KeyboardEvent) => {
                  event.stopPropagation();
                  if (event.key === "Enter" || event.key === "Escape") {
                    commit();
                  }
                }}
                sx={{
                  border: "none",
                  outline: "none",
                  background: "transparent",
                  color: "inherit",
                  font: "inherit",
                  width: 160
                }}
              />
            ) : (
              <Text size={history ? "smaller" : "small"} color="inherit" weight={history ? 400 : 500}>
                {data?.label || "Double-click to label"}
              </Text>
            )}
          </Box>
        </EdgeLabelRenderer>
      )}
    </>
  );
};

export const canvasEdgeTypes = { relationship: memo(RelationshipEdgeView) };
