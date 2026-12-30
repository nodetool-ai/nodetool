/**
 * SceneClipStageOverlay — keeps the playing clip over one card's media in the
 * shot grid. It is a child of the scene's grid, so the player inside stays
 * mounted while it moves from card to card.
 */

import React, { useLayoutEffect, useRef, useState } from "react";

import { Box, BORDER_RADIUS, Z_INDEX } from "../../components/ui_primitives";

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const SceneClipStageOverlay = ({
  shotId,
  children
}: {
  /** The shot whose card the picture covers. */
  shotId: string;
  children: React.ReactNode;
}): React.ReactElement => {
  const ref = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<Rect | null>(null);

  useLayoutEffect(() => {
    const grid = ref.current?.parentElement;
    if (!grid) {
      return;
    }
    const measure = (): void => {
      const media = grid.querySelector<HTMLElement>(
        `[data-bracket-shot-id="${CSS.escape(shotId)}"] .shot-card-media`
      );
      if (!media) {
        setRect(null);
        return;
      }
      const at = media.getBoundingClientRect();
      const origin = grid.getBoundingClientRect();
      setRect({
        left: at.left - origin.left,
        top: at.top - origin.top,
        width: at.width,
        height: at.height
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [shotId]);

  return (
    <Box
      ref={ref}
      sx={{
        position: "absolute",
        display: rect ? "block" : "none",
        ...rect,
        overflow: "hidden",
        borderRadius: BORDER_RADIUS.lg,
        zIndex: Z_INDEX.raised
      }}
    >
      {children}
    </Box>
  );
};

export default SceneClipStageOverlay;
