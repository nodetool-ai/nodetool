/**
 * ShotFrameOverlay — the frame of an AI render, drawn over the 3D viewport.
 *
 * Dims the part of the viewport that falls outside the chosen aspect ratio,
 * so what is inside the frame is exactly what the render receives.
 */
import { memo, useEffect, useRef, useState, type CSSProperties } from "react";

import {
  Box,
  Caption,
  cn,
  useDrawPalette
} from "@nodetool-ai/ui";
import { frameRect, type ShotSettings } from "./aiRender.js";

interface ShotFrameOverlayProps {
  shot: ShotSettings;
  /** Short description of the shot, shown on the frame's corner. */
  label: string;
}

const ShotFrameOverlay = ({ shot, label }: ShotFrameOverlayProps) => {
  const palette = useDrawPalette();
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    const measure = () =>
      setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const frame = frameRect(size.width, size.height, shot.aspect);
  const cropped = shot.aspect !== "viewport";

  return (
    <Box
      ref={ref}
      aria-hidden
      data-testid="shot-frame-overlay"
      className="nt-model3d-shot-frame-overlay"
    >
      {size.width > 0 && (
        <Box
          className={cn(
            "nt-model3d-shot-frame",
            cropped && "nt-model3d-shot-frame--cropped"
          )}
          style={{
            left: frame.x,
            top: frame.y,
            width: frame.width,
            height: frame.height
          }}
        >
          <Caption
            className="nt-model3d-shot-frame-label"
            style={
              { "--nt-model3d-frame-label-color": palette.white } as CSSProperties
            }
          >
            {label}
          </Caption>
        </Box>
      )}
    </Box>
  );
};

export default memo(ShotFrameOverlay);
