/**
 * ThinkingIndicator
 *
 * What a wait on a model looks like. The mark is a short row of cells with a
 * wave travelling left to right; the optional label renders as `ShimmerText`.
 * Pure CSS `@keyframes` paired with `prefers-reduced-motion: reduce` (WCAG 2.3.3).
 */

import React, { memo } from "react";
import type { CssVarStyle } from "./Box.js";
import { FlexRow } from "./FlexRow.js";
import { GAP } from "./spacing.js";
import { ShimmerText } from "./ShimmerText.js";

/** Cells in the mark. Seven reads as a stream; three reads as a countdown. */
const CELL_COUNT = 7;

export interface ThinkingIndicatorProps {
  /** What is being waited on, e.g. "Writing 6 shots". Rendered shimmering. */
  label?: React.ReactNode;
  /** Mark height in px. The label keeps its inherited size. */
  size?: number;
  /**
   * Announce the label to assistive tech. Leave off where the surrounding
   * surface already owns a live region — two announcements of one wait is
   * worse than none.
   */
  announce?: boolean;
  className?: string;
}

const ThinkingIndicatorInternal: React.FC<ThinkingIndicatorProps> = ({
  label,
  size = 14,
  announce = false,
  className
}) => {
  const markStyle: CssVarStyle | undefined =
    size !== 14 ? { "--nt-thinking-size": `${size}px` } : undefined;

  return (
    <FlexRow
      gap={GAP.compact}
      align="center"
      className={className}
      role={announce ? "status" : undefined}
      aria-live={announce ? "polite" : undefined}
    >
      <div
        className="nt-thinking-indicator__mark"
        aria-hidden="true"
        style={markStyle}
        data-testid="thinking-mark"
      >
        {Array.from({ length: CELL_COUNT }, (_, index) => (
          <div
            key={index}
            className="nt-thinking-indicator__cell"
            style={
              index > 0
                ? ({ "--nt-thinking-delay": `${index * 0.09}s` } as CssVarStyle)
                : undefined
            }
          />
        ))}
      </div>
      {label ? <ShimmerText>{label}</ShimmerText> : null}
    </FlexRow>
  );
};

export const ThinkingIndicator = memo(ThinkingIndicatorInternal);
ThinkingIndicator.displayName = "ThinkingIndicator";

export default ThinkingIndicator;
