/**
 * The divider above the piano roll's velocity or controller lane. Drag it, or
 * focus it and press the arrow keys, to resize the lane.
 */

import React, { memo, useRef } from "react";
import "../../styles/midiStep.css";

const KEYBOARD_STEP_PX = 8;

interface LaneResizeHandleProps {
  label: string;
  heightPx: number;
  minPx: number;
  maxPx: number;
  onResize: (heightPx: number) => void;
}

export const LaneResizeHandle: React.FC<LaneResizeHandleProps> = memo(
  ({ label, heightPx, minPx, maxPx, onResize }) => {
    const startRef = useRef<{ y: number; height: number } | null>(null);
    const clamp = (px: number): number => Math.round(Math.min(maxPx, Math.max(minPx, px)));
    return (
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={label}
        aria-valuenow={heightPx}
        aria-valuemin={minPx}
        aria-valuemax={maxPx}
        tabIndex={0}
        className="nt-timeline-lane-resize-handle"
        onPointerDown={(e) => {
          if (e.button !== 0) {
            return;
          }
          startRef.current = { y: e.clientY, height: heightPx };
          e.currentTarget.dataset.dragging = "";
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Without capture the drag still works while the pointer stays on the handle.
          }
        }}
        onPointerMove={(e) => {
          const start = startRef.current;
          if (start) {
            // The lane sits under the handle: dragging up makes it taller.
            onResize(clamp(start.height + start.y - e.clientY));
          }
        }}
        onPointerUp={(e) => {
          startRef.current = null;
          delete e.currentTarget.dataset.dragging;
        }}
        onPointerCancel={(e) => {
          startRef.current = null;
          delete e.currentTarget.dataset.dragging;
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            onResize(clamp(heightPx + (e.key === "ArrowUp" ? KEYBOARD_STEP_PX : -KEYBOARD_STEP_PX)));
          }
        }}
      />
    );
  }
);

LaneResizeHandle.displayName = "LaneResizeHandle";
