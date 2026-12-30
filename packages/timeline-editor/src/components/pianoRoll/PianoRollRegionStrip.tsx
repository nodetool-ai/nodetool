/**
 * The region strip under the ruler: a bar the width of the clip, filled with
 * the clip color and named at both ends. Past the clip's end it shows the same
 * darker shade as the grid.
 */

import React, { memo, type CSSProperties } from "react";
import type { TimelineClip } from "@nodetool-ai/timeline";

import { Caption } from "@nodetool-ai/ui";
import { tickToX, type PianoRollGeometry } from "./pianoRollGeometry.js";
import "../../styles/midiStep.css";

/**
 * One short badge per active region parameter (CE6, D53), so a clip that
 * plays differently from its stored notes says so where the notes are drawn.
 */
export function regionParamBadges(
  clip: Pick<TimelineClip, "transpose" | "velocityOffset" | "quantize">
): string[] {
  const badges: string[] = [];
  const t = clip.transpose ?? 0;
  if (t !== 0) badges.push(`${t > 0 ? "+" : ""}${t} st`);
  const v = clip.velocityOffset ?? 0;
  if (v !== 0) badges.push(`Vel ${v > 0 ? "+" : ""}${v}`);
  if (clip.quantize && clip.quantize.strength > 0) {
    badges.push(`Q ${clip.quantize.grid} ${clip.quantize.strength}%`);
  }
  return badges;
}

/** Height of the strip. */
export const REGION_STRIP_HEIGHT_PX = 14;

interface PianoRollRegionStripProps {
  geometry: PianoRollGeometry;
  widthPx: number;
  windowFromTick: number;
  windowToTick: number;
  name: string;
  /** A plain clip color. Absent falls back to the theme primary color. */
  clipColor?: string;
  /** Active region parameters, from {@link regionParamBadges}. */
  badges?: readonly string[];
}

export const PianoRollRegionStrip: React.FC<PianoRollRegionStripProps> = memo(
  ({ geometry, widthPx, windowFromTick, windowToTick, name, clipColor, badges = [] }) => {
    const left = Math.max(0, tickToX(windowFromTick, geometry));
    const right = Math.min(widthPx, tickToX(windowToTick, geometry));
    const barStyle = {
      left,
      width: right - left,
      ...(clipColor ? { "--nt-timeline-region-fill": clipColor } : undefined)
    } as CSSProperties;
    return (
      <div
        data-testid="piano-roll-region-strip"
        className="nt-timeline-region-strip"
      >
        {right > left && (
          <div className="nt-timeline-region-strip-bar" style={barStyle}>
            <Caption color="inherit" className="nt-timeline-region-strip-label">{name}</Caption>
            {badges.length > 0 && (
              <Caption
                color="inherit"
                data-testid="piano-roll-region-badges"
                className="nt-timeline-region-strip-label"
              >
                {badges.join(" · ")}
              </Caption>
            )}
            <Caption color="inherit" className="nt-timeline-region-strip-label">{name}</Caption>
          </div>
        )}
      </div>
    );
  }
);

PianoRollRegionStrip.displayName = "PianoRollRegionStrip";
