/**
 * The item numbers on screen, in the same place as in the picture the agent
 * gets. They show while a request is being written, and on the item under the
 * pointer, so "make 7 warmer" works for both sides.
 */

import { ViewportPortal, useViewport } from "@xyflow/react";
import { useTheme } from "@mui/material/styles";

import { useCreativeCanvas } from "./CreativeCanvasStore";
import { TAG_HEIGHT, tagAnchors } from "./canvasCapture";
import { BORDER_RADIUS, Box, SPACING, Text } from "../ui_primitives";

/** React Flow raises a selected node by 1000 inside the viewport. */
const TAG_Z = 2000;

export const CanvasTagLayer = ({
  hoveredId
}: {
  hoveredId: string | null;
}): React.ReactElement | null => {
  const theme = useTheme();
  const { x, y, zoom } = useViewport();
  const items = useCreativeCanvas((state) => state.items);
  const relationships = useCreativeCanvas((state) => state.relationships);
  const tags = useCreativeCanvas((state) => state.tags);
  const selectedIds = useCreativeCanvas((state) => state.selectedIds);
  const frame = useCreativeCanvas((state) => state.frame);
  const writing = useCreativeCanvas((state) => state.composerOpen || state.composerFocused);

  if (!writing && !hoveredId) {
    return null;
  }
  const region = {
    x: -x / zoom,
    y: -y / zoom,
    width: frame.width / zoom,
    height: frame.height / zoom
  };
  // Strokes and arrows show theirs only under the pointer: people name
  // pictures, and a number on every mark would hide the work.
  const named = new Set(items.filter((item) => item.type !== "ink").map((item) => item.id));
  const selected = new Set(selectedIds);
  const anchors = tagAnchors({ items, relationships, tags, selectedIds }, region, zoom).filter(
    (anchor) => anchor.id === hoveredId || (writing && named.has(anchor.id))
  );
  // Inside the viewport the numbers stay under the composer and toolbars. The
  // scale is undone, so they keep one size at every zoom.
  return (
    <ViewportPortal>
      {anchors.map((anchor) => (
        <Box
          key={anchor.id}
          aria-hidden
          data-testid={`canvas-tag-${anchor.tag}`}
          sx={{
            position: "absolute",
            top: 0,
            left: 0,
            transform: `translate(${region.x + Math.max(anchor.x, 0) / zoom}px, ${region.y + Math.max(anchor.y - TAG_HEIGHT - 2, 0) / zoom}px) scale(${1 / zoom})`,
            transformOrigin: "0 0",
            zIndex: TAG_Z,
            pointerEvents: "none",
            height: TAG_HEIGHT,
            display: "flex",
            alignItems: "center",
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
            minWidth: TAG_HEIGHT,
            justifyContent: "center"
          }}
        >
          <Text size="smaller" weight={600} color="inherit">
            {anchor.tag}
          </Text>
        </Box>
      ))}
    </ViewportPortal>
  );
};
