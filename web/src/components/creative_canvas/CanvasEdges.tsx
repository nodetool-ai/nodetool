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
import type { RelationshipType } from "./types";
import { BORDER_RADIUS, Box, SPACING, Text } from "../ui_primitives";

export type CanvasEdgeData = { kind: RelationshipType; label?: string };
export type CanvasEdge = Edge<CanvasEdgeData>;

const center = (node: InternalNode): { x: number; y: number; w: number; h: number } => {
  const w = node.measured.width ?? 0;
  const h = node.measured.height ?? 0;
  return {
    x: node.internals.positionAbsolute.x + w / 2,
    y: node.internals.positionAbsolute.y + h / 2,
    w,
    h
  };
};

/** Point where the line from the box centre towards (tx, ty) leaves the box. */
const borderPoint = (
  box: { x: number; y: number; w: number; h: number },
  tx: number,
  ty: number,
  gap: number
): { x: number; y: number } => {
  const dx = tx - box.x;
  const dy = ty - box.y;
  if (dx === 0 && dy === 0) {
    return { x: box.x, y: box.y };
  }
  const sx = box.w / 2 / Math.abs(dx || 1e-9);
  const sy = box.h / 2 / Math.abs(dy || 1e-9);
  const s = Math.min(sx, sy);
  const len = Math.hypot(dx, dy);
  return {
    x: box.x + dx * s + (dx / len) * gap,
    y: box.y + dy * s + (dy / len) * gap
  };
};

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
  const a = center(sourceNode);
  const b = center(targetNode);
  const start = borderPoint(a, b.x, b.y, 8);
  const end = borderPoint(b, a.x, a.y, 8);
  const history = data?.kind === "derived_from";

  // A gentle curve reads as hand placed and keeps parallel arrows apart.
  const mx = (start.x + end.x) / 2;
  const my = (start.y + end.y) / 2;
  const nx = -(end.y - start.y) * 0.12;
  const ny = (end.x - start.x) * 0.12;
  const cx = mx + (history ? 0 : nx);
  const cy = my + (history ? 0 : ny);
  const path = `M ${start.x} ${start.y} Q ${cx} ${cy} ${end.x} ${end.y}`;
  const labelX = (start.x + 2 * cx + end.x) / 4;
  const labelY = (start.y + 2 * cy + end.y) / 4;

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
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: "all",
              px: SPACING.sm,
              py: SPACING.micro,
              borderRadius: BORDER_RADIUS.sm,
              bgcolor: theme.vars.palette.background.default,
              color: history ? theme.vars.palette.text.secondary : theme.vars.palette.error.main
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
