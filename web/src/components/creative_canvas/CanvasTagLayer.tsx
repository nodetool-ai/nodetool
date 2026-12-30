/**
 * The item numbers on screen, in the same place as in the picture the agent
 * gets. They show while a request is being written, and on the item under the
 * pointer, so "make 7 warmer" works for both sides.
 */

import { memo, useMemo } from "react";
import type { StageSlotContext } from "@nodetool-ai/canvas-stage";
import { useTheme } from "@mui/material/styles";

import { isCanvasItemHidden, useCreativeCanvas } from "./CreativeCanvasStore";
import { layoutTags, tagAnchors } from "./tagLayout";
import type { CanvasItem } from "./types";
import { BORDER_RADIUS, FlexRow, SPACING, Text, Z_INDEX } from "../ui_primitives";

export interface CanvasTagLayerProps {
  readonly slot?: StageSlotContext;
}

const previewResolvedItems = (
  items: readonly CanvasItem[],
  slot: StageSlotContext | undefined
): CanvasItem[] => {
  if (!slot) {
    return [...items];
  }
  return items.map((item) => {
    const live = slot.itemsById.get(item.id);
    if (
      !live ||
      (live.x === item.x &&
        live.y === item.y &&
        live.width === item.width &&
        live.height === item.height)
    ) {
      return item;
    }
    return {
      ...item,
      x: live.x,
      y: live.y,
      width: live.width,
      height: live.height
    };
  });
};

/**
 * Active overlay mounted only while tags are actually shown (composer
 * open/focused or an item hovered) so idle pan/zoom frames pay zero React
 * re-renders.
 */
const CanvasTagOverlay = ({
  hoveredId,
  writing,
  slot
}: {
  hoveredId: string | null;
  writing: boolean;
  slot?: StageSlotContext;
}): React.ReactElement | null => {
  const theme = useTheme();
  const storeViewport = useCreativeCanvas((state) => state.viewport);
  const items = useCreativeCanvas((state) => state.items);
  const itemsById = useCreativeCanvas((state) => state.itemsById);
  const hiddenParentIds = useCreativeCanvas((state) => state.hiddenParentIds);
  const relationships = useCreativeCanvas((state) => state.relationships);
  const tags = useCreativeCanvas((state) => state.tags);
  const selectedIds = useCreativeCanvas((state) => state.selectedIds);
  const frame = useCreativeCanvas((state) => state.frame);

  const camera = slot?.camera ?? storeViewport;
  const { x, y, zoom } = camera;
  const viewWidth = slot && slot.size.width > 0 ? slot.size.width : frame.width;
  const viewHeight = slot && slot.size.height > 0 ? slot.size.height : frame.height;

  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const resolvedItems = useMemo(
    () => previewResolvedItems(items, slot),
    [items, slot]
  );
  const resolvedById = useMemo(
    () =>
      slot
        ? Object.fromEntries(resolvedItems.map((item) => [item.id, item]))
        : itemsById,
    [itemsById, resolvedItems, slot]
  );

  const region = {
    x: -x / zoom,
    y: -y / zoom,
    width: viewWidth / zoom,
    height: viewHeight / zoom
  };

  // Always compute and lay out tags over ALL visible anchors identically to
  // `canvasCapture.ts` first, then filter to the subset shown in hover or
  // writing mode so coincident items keep exact collision-shifted coordinates.
  const visibleItems = resolvedItems.filter(
    (item) => !isCanvasItemHidden(item, resolvedById, hiddenParentIds)
  );
  const allAnchors = tagAnchors(
    {
      items: visibleItems,
      itemsById: resolvedById,
      hiddenParentIds,
      relationships,
      tags,
      selectedIds
    },
    region,
    zoom
  );

  if (allAnchors.length === 0) {
    return null;
  }

  const allPlaced = layoutTags(allAnchors, {
    width: viewWidth,
    height: viewHeight
  });

  let placedTags = allPlaced;
  if (!writing && hoveredId) {
    placedTags = allPlaced.filter((placed) => placed.id === hoveredId);
  } else {
    // Strokes and arrows show theirs only under the pointer: people name
    // pictures, and a number on every mark would hide the work.
    const named = new Set<string>();
    for (const item of visibleItems) {
      if (item.type !== "ink") {
        named.add(item.id);
      }
    }
    placedTags = allPlaced.filter(
      (placed) => placed.id === hoveredId || (writing && named.has(placed.id))
    );
  }

  if (placedTags.length === 0) {
    return null;
  }

  // Rendered in canvas-space inside `<CanvasStage overlay={...}>`. The scale
  // is undone so tags keep the exact viewport-CSS-pixel rectangles from `layoutTags`.
  return (
    <>
      {placedTags.map((placed) => (
        <FlexRow
          key={placed.id}
          aria-hidden
          data-testid={`canvas-tag-${placed.tag}`}
          align="center"
          justify="center"
          sx={{
            position: "absolute",
            top: 0,
            left: 0,
            transform: `translate(${region.x + placed.x / zoom}px, ${region.y + placed.y / zoom}px) scale(${1 / zoom})`,
            transformOrigin: "0 0",
            zIndex: Z_INDEX.canvasTagOverlay,
            pointerEvents: "none",
            width: placed.width,
            height: placed.height,
            px: SPACING.xs,
            borderRadius: BORDER_RADIUS.xs,
            bgcolor: selected.has(placed.id)
              ? theme.vars.palette.primary.main
              : theme.vars.palette.background.paper,
            color: selected.has(placed.id)
              ? theme.vars.palette.primary.contrastText
              : theme.vars.palette.text.primary,
            border: `1px solid ${selected.has(placed.id) ? theme.vars.palette.primary.main : theme.vars.palette.divider}`,
            boxSizing: "border-box"
          }}
        >
          <Text size="smaller" weight={600} color="inherit">
            {placed.tag}
          </Text>
        </FlexRow>
      ))}
    </>
  );
};

export const CanvasTagLayer = memo(
  ({ slot }: CanvasTagLayerProps): React.ReactElement | null => {
    const writing = useCreativeCanvas(
      (state) => state.composerOpen || state.composerFocused
    );
    const hoveredId = useCreativeCanvas((state) => state.hoveredId);
    if (!writing && !hoveredId) {
      return null;
    }
    return <CanvasTagOverlay hoveredId={hoveredId} writing={writing} slot={slot} />;
  }
);
CanvasTagLayer.displayName = "CanvasTagLayer";
