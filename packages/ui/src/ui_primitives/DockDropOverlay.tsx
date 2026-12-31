/**
 * DockDropOverlay
 *
 * The preview a docking drag draws over the group under the pointer: the part
 * of the group the dragged panel will take once it is dropped. `center` adds
 * the panel to the group as a tab and fills the group. An edge splits the
 * group and fills that half.
 *
 * `dockZoneAt` picks the zone from the pointer position, so every dock host
 * splits a group at the same distances from its edges.
 *
 * The overlay ignores the pointer. Place it inside a positioned container.
 */

import { forwardRef, memo } from "react";

import { joinClassNames } from "./Box.js";

export type DockZone = "center" | "top" | "bottom" | "left" | "right";

/** Fraction of a group's width or height, from an edge, that splits it on drop. */
export const DOCK_EDGE_FRACTION = 0.28;

export interface DockRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * The zone a drop at (`x`, `y`) lands in. The nearest allowed edge wins
 * inside {@link DOCK_EDGE_FRACTION} of it, and the rest of the group is
 * `center`. Returns null outside the rectangle.
 */
export function dockZoneAt(rect: DockRect, x: number, y: number, allowed: readonly DockZone[]): DockZone | null {
  if (rect.width <= 0 || rect.height <= 0) { return null; }
  const fx = (x - rect.left) / rect.width;
  const fy = (y - rect.top) / rect.height;
  if (fx < 0 || fx > 1 || fy < 0 || fy > 1) { return null; }
  const distances: ReadonlyArray<readonly [DockZone, number]> = [["left", fx], ["right", 1 - fx], ["top", fy], ["bottom", 1 - fy]];
  let best: DockZone | null = null;
  let bestDistance = DOCK_EDGE_FRACTION;
  for (const [zone, distance] of distances) {
    if (allowed.includes(zone) && distance < bestDistance) { best = zone; bestDistance = distance; }
  }
  if (best) { return best; }
  return allowed.includes("center") ? "center" : null;
}

export interface DockDropOverlayProps {
  /** The zone to preview. Nothing renders while it is null. */
  zone: DockZone | null;
}

const DockDropOverlayBase = forwardRef<HTMLDivElement, DockDropOverlayProps>(function DockDropOverlay({ zone }, ref) {
  if (!zone) { return null; }
  return (
    <div
      ref={ref}
      aria-hidden
      data-dock-drop-zone={zone}
      className={joinClassNames("nt-dock-drop-overlay", `nt-dock-drop-overlay--${zone}`)}
    />
  );
});

export const DockDropOverlay = memo(DockDropOverlayBase);
DockDropOverlay.displayName = "DockDropOverlay";
