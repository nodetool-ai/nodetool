/**
 * The item numbers on screen, in the same place as in the picture the agent
 * gets. They show while a request is being written, and on the item under the
 * pointer, so "make 7 warmer" works for both sides.
 */

import { memo, useMemo } from "react";
import { ViewportPortal, useViewport } from "@xyflow/react";
import { useTheme } from "@mui/material/styles";

import { isCanvasItemHidden, useCreativeCanvas } from "./CreativeCanvasStore";
import { TAG_HEIGHT, tagAnchors, type TagAnchor } from "./canvasCapture";
import { BORDER_RADIUS, FlexRow, SPACING, Text, Z_INDEX } from "../ui_primitives";

/**
 * Active overlay that subscribes to `useViewport()`. Mounted only while tags
 * are actually shown (composer open/focused or an item hovered) so idle
 * pan/zoom frames pay zero React re-renders.
 */
const CanvasTagOverlay = ({
  hoveredId,
  writing
}: {
  hoveredId: string | null;
  writing: boolean;
}): React.ReactElement | null => {
  const theme = useTheme();
  const { x, y, zoom } = useViewport();
  const items = useCreativeCanvas((state) => state.items);
  const itemsById = useCreativeCanvas((state) => state.itemsById);
  const hiddenParentIds = useCreativeCanvas((state) => state.hiddenParentIds);
  const relationships = useCreativeCanvas((state) => state.relationships);
  const tags = useCreativeCanvas((state) => state.tags);
  const selectedIds = useCreativeCanvas((state) => state.selectedIds);
  const frame = useCreativeCanvas((state) => state.frame);

  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const region = {
    x: -x / zoom,
    y: -y / zoom,
    width: frame.width / zoom,
    height: frame.height / zoom
  };

  // When only hovering a single item (not writing), compute only that item's
  // anchor rather than walking every item and relationship on the board.
  let anchors: TagAnchor[];
  if (!writing && hoveredId) {
    const hoveredItem = itemsById[hoveredId];
    if (hoveredItem && isCanvasItemHidden(hoveredItem, itemsById, hiddenParentIds)) {
      anchors = [];
    } else if (hoveredItem) {
      const subset = [hoveredItem];
      const seen = new Set<string>([hoveredItem.id]);
      let parentId = hoveredItem.parentId;
      while (parentId && !seen.has(parentId)) {
        seen.add(parentId);
        const parent = itemsById[parentId];
        if (!parent) {
          break;
        }
        subset.push(parent);
        parentId = parent.parentId;
      }
      anchors = tagAnchors(
        { items: subset, itemsById, hiddenParentIds, relationships: [], tags, selectedIds },
        region,
        zoom
      ).filter((anchor) => anchor.id === hoveredId);
    } else {
      const visibleItems = items.filter(
        (item) => !isCanvasItemHidden(item, itemsById, hiddenParentIds)
      );
      anchors = tagAnchors(
        { items: visibleItems, itemsById, hiddenParentIds, relationships, tags, selectedIds },
        region,
        zoom
      ).filter((anchor) => anchor.id === hoveredId);
    }
  } else {
    // Strokes and arrows show theirs only under the pointer: people name
    // pictures, and a number on every mark would hide the work.
    const visibleItems = items.filter(
      (item) => !isCanvasItemHidden(item, itemsById, hiddenParentIds)
    );
    const named = new Set<string>();
    for (const item of visibleItems) {
      if (item.type !== "ink") {
        named.add(item.id);
      }
    }
    anchors = tagAnchors(
      { items: visibleItems, itemsById, hiddenParentIds, relationships, tags, selectedIds },
      region,
      zoom
    ).filter((anchor) => anchor.id === hoveredId || (writing && named.has(anchor.id)));
  }

  if (anchors.length === 0) {
    return null;
  }

  // Inside the viewport the numbers stay under the composer and toolbars. The
  // scale is undone, so they keep one size at every zoom.
  return (
    <ViewportPortal>
      {anchors.map((anchor) => (
        <FlexRow
          key={anchor.id}
          aria-hidden
          data-testid={`canvas-tag-${anchor.tag}`}
          align="center"
          justify="center"
          sx={{
            position: "absolute",
            top: 0,
            left: 0,
            transform: `translate(${region.x + Math.max(anchor.x, 0) / zoom}px, ${region.y + Math.max(anchor.y - TAG_HEIGHT - 2, 0) / zoom}px) scale(${1 / zoom})`,
            transformOrigin: "0 0",
            zIndex: Z_INDEX.canvasTagOverlay,
            pointerEvents: "none",
            height: TAG_HEIGHT,
            px: SPACING.xs,
            borderRadius: BORDER_RADIUS.xs,
            bgcolor: selected.has(anchor.id)
              ? theme.vars.palette.primary.main
              : theme.vars.palette.background.paper,
            color: selected.has(anchor.id)
              ? theme.vars.palette.primary.contrastText
              : theme.vars.palette.text.primary,
            border: `1px solid ${selected.has(anchor.id) ? theme.vars.palette.primary.main : theme.vars.palette.divider}`,
            boxSizing: "border-box",
            minWidth: TAG_HEIGHT
          }}
        >
          <Text size="smaller" weight={600} color="inherit">
            {anchor.tag}
          </Text>
        </FlexRow>
      ))}
    </ViewportPortal>
  );
};

export const CanvasTagLayer = memo((): React.ReactElement | null => {
  const writing = useCreativeCanvas((state) => state.composerOpen || state.composerFocused);
  const hoveredId = useCreativeCanvas((state) => state.hoveredId);
  if (!writing && !hoveredId) {
    return null;
  }
  return <CanvasTagOverlay hoveredId={hoveredId} writing={writing} />;
});
CanvasTagLayer.displayName = "CanvasTagLayer";
