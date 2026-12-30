/**
 * Relationship edges rendered in `<CanvasStage>`'s raised `edges` slot above
 * items. Annotation arrows are drawn by the person and carry an optional label;
 * `derived_from` edges record provenance history. Neither kind executes anything.
 */

import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import type { StageSlotContext } from "@nodetool-ai/canvas-stage";
import { useTheme } from "@mui/material/styles";

import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { planVisibleEdges } from "./edgeLayout";
import type { CanvasRelationship } from "./types";
import { BORDER_RADIUS, Box, SPACING, Text, Z_INDEX } from "../ui_primitives";

export interface CanvasEdgesLayerProps {
  readonly slot: StageSlotContext;
  readonly relationships: readonly CanvasRelationship[];
  readonly selectedEdgeIds: readonly string[];
  readonly laterResults: ReadonlySet<string>;
  readonly onSelectEdge: (id: string) => void;
}

interface EdgeLabelChipProps {
  readonly id: string;
  readonly history: boolean;
  readonly label: string | undefined;
  readonly tag: number | undefined;
  readonly selected: boolean;
  readonly stroke: string;
  readonly x: number;
  readonly y: number;
  readonly onSelectEdge: (id: string) => void;
}

const edgeAccessibleName = (
  label: string | undefined,
  tag: number | undefined
): string => {
  const prefix = tag !== undefined ? `Annotation arrow ${tag}` : "Annotation arrow";
  return label ? `${prefix}: ${label}` : `${prefix}, unlabeled`;
};

const EdgeLabelChip = memo(
  ({
    id,
    history,
    label,
    tag,
    selected,
    stroke,
    x,
    y,
    onSelectEdge
  }: EdgeLabelChipProps): React.ReactElement | null => {
    const theme = useTheme();
    const store = useCreativeCanvasStoreApi();
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(label ?? "");
    const inputRef = useRef<HTMLInputElement>(null);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const cancelledRef = useRef(false);

    useEffect(() => {
      if (editing) {
        cancelledRef.current = false;
        setDraft(label ?? "");
        requestAnimationFrame(() => inputRef.current?.focus());
      }
    }, [editing, label]);

    if (history && !label) {
      return null;
    }

    const restoreButtonFocus = (): void => {
      requestAnimationFrame(() => buttonRef.current?.focus());
    };

    const commit = (restoreFocus = false): void => {
      if (cancelledRef.current) {
        return;
      }
      setEditing(false);
      if (draft !== (label ?? "")) {
        store.getState().updateRelationship(id, { label: draft || undefined });
      }
      if (restoreFocus) {
        restoreButtonFocus();
      }
    };

    const cancel = (): void => {
      cancelledRef.current = true;
      setDraft(label ?? "");
      setEditing(false);
      restoreButtonFocus();
    };

    if (history) {
      return (
        <Box
          data-stage-interactive="drag select keys"
          sx={{
            position: "absolute",
            top: 0,
            left: 0,
            transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`,
            pointerEvents: "auto",
            zIndex: Z_INDEX.dropdown,
            px: SPACING.sm,
            py: SPACING.micro,
            borderRadius: BORDER_RADIUS.sm,
            bgcolor: theme.vars.palette.background.paper,
            border: `1px solid ${theme.vars.palette.divider}`,
            color: theme.vars.palette.text.secondary
          }}
        >
          <Text size="smaller" color="inherit" weight={400}>
            {label}
          </Text>
        </Box>
      );
    }

    if (editing) {
      return (
        <Box
          data-stage-interactive="drag select keys"
          sx={{
            position: "absolute",
            top: 0,
            left: 0,
            transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`,
            pointerEvents: "auto",
            zIndex: Z_INDEX.dropdown,
            px: SPACING.sm,
            py: SPACING.micro,
            borderRadius: BORDER_RADIUS.sm,
            bgcolor: theme.vars.palette.background.paper,
            border: `1px solid ${stroke}`,
            color: theme.vars.palette.text.primary
          }}
        >
          <Box
            component="input"
            ref={inputRef}
            aria-label="Annotation arrow label"
            value={draft}
            placeholder="Label"
            onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
              setDraft(event.target.value)
            }
            onBlur={() => commit(false)}
            onKeyDown={(event: React.KeyboardEvent) => {
              event.stopPropagation();
              if (event.key === "Enter") {
                event.preventDefault();
                commit(true);
              } else if (event.key === "Escape") {
                event.preventDefault();
                cancel();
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
        </Box>
      );
    }

    const visibleChip = Boolean(label) || selected;

    return (
      <Box
        component="button"
        type="button"
        ref={buttonRef}
        data-stage-interactive="drag select keys"
        data-edge-control-id={id}
        aria-label={edgeAccessibleName(label, tag)}
        aria-pressed={selected}
        onClick={(event: React.MouseEvent) => {
          event.stopPropagation();
          onSelectEdge(id);
        }}
        onDoubleClick={(event: React.MouseEvent) => {
          event.stopPropagation();
          onSelectEdge(id);
          setEditing(true);
        }}
        onKeyDown={(event: React.KeyboardEvent) => {
          if (event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            onSelectEdge(id);
          } else if (event.key === "Enter" || event.key === "F2") {
            event.preventDefault();
            event.stopPropagation();
            onSelectEdge(id);
            setEditing(true);
          }
        }}
        sx={{
          position: "absolute",
          top: 0,
          left: 0,
          transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`,
          pointerEvents: visibleChip ? "auto" : "none",
          zIndex: Z_INDEX.dropdown,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
          font: "inherit",
          minWidth: SPACING.xl,
          minHeight: SPACING.xl,
          px: visibleChip ? SPACING.sm : SPACING.xs,
          py: SPACING.micro,
          borderRadius: BORDER_RADIUS.sm,
          bgcolor: theme.vars.palette.background.paper,
          border: `1px solid ${stroke}`,
          color: label
            ? theme.vars.palette.text.primary
            : theme.vars.palette.text.secondary,
          opacity: visibleChip ? 1 : 0,
          "&:focus-visible": {
            opacity: 1,
            pointerEvents: "auto",
            outline: `2px solid ${theme.vars.palette.primary.main}`,
            outlineOffset: 2
          }
        }}
      >
        {visibleChip ? (
          <Text size="small" color="inherit" weight={500}>
            {label || "Double-click to label"}
          </Text>
        ) : (
          <Text size="smaller" color="inherit" weight={500}>
            Label
          </Text>
        )}
      </Box>
    );
  }
);
EdgeLabelChip.displayName = "EdgeLabelChip";

export const CanvasEdgesLayer = memo(
  ({
    slot,
    relationships,
    selectedEdgeIds,
    laterResults,
    onSelectEdge
  }: CanvasEdgesLayerProps): React.ReactElement | null => {
    const theme = useTheme();
    const tags = useCreativeCanvas((state) => state.tags);
    const markerPrefix = useId();
    const selectedItemSet = useMemo(
      () => new Set(slot.selectedIds),
      [slot.selectedIds]
    );
    const selectedEdgeSet = useMemo(
      () => new Set(selectedEdgeIds),
      [selectedEdgeIds]
    );

    const annotationMarkerId = `${markerPrefix}-ann`;
    const annotationSelectedMarkerId = `${markerPrefix}-ann-sel`;
    const derivedMarkerId = `${markerPrefix}-der`;

    const planned = useMemo(
      () =>
        planVisibleEdges({
          relationships,
          absoluteRects: slot.absoluteRects,
          selectedItemIds: selectedItemSet,
          laterResults,
          selectedEdgeIds: selectedEdgeSet
        }),
      [
        relationships,
        slot.absoluteRects,
        selectedItemSet,
        laterResults,
        selectedEdgeSet
      ]
    );

    if (planned.length === 0) {
      return null;
    }

    return (
      <>
        <svg
          width="100%"
          height="100%"
          style={{
            position: "absolute",
            inset: 0,
            overflow: "visible",
            pointerEvents: "none"
          }}
        >
          <defs>
            <marker
              id={annotationMarkerId}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill={theme.vars.palette.error.main} />
            </marker>
            <marker
              id={annotationSelectedMarkerId}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill={theme.vars.palette.primary.main} />
            </marker>
            <marker
              id={derivedMarkerId}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="5"
              markerHeight="5"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill={theme.vars.palette.text.secondary} />
            </marker>
          </defs>
          {planned.map(({ rel, history, selected, path }) => {
            const stroke = history
              ? theme.vars.palette.text.secondary
              : selected
                ? theme.vars.palette.primary.main
                : theme.vars.palette.error.main;
            const markerId = history
              ? derivedMarkerId
              : selected
                ? annotationSelectedMarkerId
                : annotationMarkerId;
            return (
              <g
                key={rel.id}
                data-edge-id={rel.id}
                data-selected={selected ? "true" : undefined}
              >
                <path
                  d={path}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={history ? 1.5 : 3}
                  strokeDasharray={history ? "4 6" : undefined}
                  strokeLinecap="round"
                  opacity={history ? 0.7 : 1}
                  markerEnd={`url(#${markerId})`}
                  style={{ pointerEvents: "none" }}
                />
                {!history && (
                  <path
                    d={path}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={16}
                    data-stage-interactive="drag select"
                    style={{ pointerEvents: "stroke", cursor: "pointer" }}
                    onClick={(event) => {
                      event.stopPropagation();
                      onSelectEdge(rel.id);
                    }}
                  />
                )}
              </g>
            );
          })}
        </svg>
        {planned.map(({ rel, history, selected, labelPos, label }) => {
          const stroke = history
            ? theme.vars.palette.text.secondary
            : selected
              ? theme.vars.palette.primary.main
              : theme.vars.palette.error.main;
          return (
            <EdgeLabelChip
              key={rel.id}
              id={rel.id}
              history={history}
              label={label}
              tag={tags[rel.id]}
              selected={selected}
              stroke={stroke}
              x={labelPos.x}
              y={labelPos.y}
              onSelectEdge={onSelectEdge}
            />
          );
        })}
      </>
    );
  }
);
CanvasEdgesLayer.displayName = "CanvasEdgesLayer";
