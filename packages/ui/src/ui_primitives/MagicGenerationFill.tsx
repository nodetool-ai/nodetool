/**
 * MagicGenerationFill
 *
 * The one "AI is generating this right now" effect. Every surface that shows
 * media being generated renders it: the sketch canvas (over a generating
 * layer's bounds) and its layers-panel thumbnail, timeline clips and the
 * preview compositor, storyboard shot cards, chat's media placeholder grid and
 * the setup contact sheet.
 *
 * The effect is a set of translucent radial colour blooms that orbit and
 * drift slowly behind a faint, steady central glow. `framed` adds a
 * subtle border for surfaces with no border of their own
 * (the sketch canvas).
 *
 * The fill positions and clips itself: it covers its nearest positioned
 * ancestor edge to edge, so the parent only needs `position: relative`. Pass
 * the parent's `borderRadius` so the blooms clip to the same shape. Content
 * underneath stays visible through the wash. Motion stops under
 * prefers-reduced-motion and the static blooms remain.
 */

import { memo } from "react";
import { joinClassNames } from "./Box.js";

export interface MagicGenerationFillProps {
  /** Corner radius of the host, so the blooms clip to its shape. */
  borderRadius?: number | string;
  /** Stacking order within the host. */
  zIndex?: number;
  /** Adds a subtle static border around the fill. */
  framed?: boolean;
  "data-testid"?: string;
}

const MagicGenerationFill = ({
  borderRadius,
  zIndex,
  framed = false,
  "data-testid": testId
}: MagicGenerationFillProps) => (
  <span
    aria-hidden
    className={joinClassNames(
      "nt-magic-fill",
      framed && "nt-magic-fill--framed",
      "magic-generation-fill"
    )}
    data-testid={testId}
    style={{ borderRadius, zIndex }}
  >
    <span className="nt-magic-fill__bloom" />
    <span className="nt-magic-fill__bloom-reverse" />
    <span className="nt-magic-fill__core" />
  </span>
);

export default memo(MagicGenerationFill);
