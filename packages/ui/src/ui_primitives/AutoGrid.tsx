/**
 * AutoGrid Component
 *
 * A responsive CSS grid that fills a row with as many columns of at least
 * `minItemWidth` as fit. Replaces hand-written
 * `repeat(auto-fill, minmax(Npx, 1fr))` grid declarations.
 */

import React, { forwardRef, memo } from "react";
import {
  type CssVarStyle,
  joinClassNames,
  resolveSpacingModifier
} from "./Box.js";
import { SPACING, resolveSpacing, type SpacingValue } from "./spacing.js";

export interface AutoGridProps {
  /** Minimum column width in px, default 200 */
  minItemWidth?: number;
  /** Gap (SPACING units), default SPACING.md (8px) */
  gap?: SpacingValue;
  /**
   * `auto-fill` keeps empty tracks (items stay their min width in a sparse row);
   * `auto-fit` collapses them so items stretch. Default "fill".
   */
  fill?: "fill" | "fit";
  children?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  role?: string;
  "aria-label"?: string;
}

/**
 * AutoGrid - A responsive auto-fill/auto-fit grid
 */
export const AutoGrid = memo(
  forwardRef<HTMLDivElement, AutoGridProps>((allProps, ref) => {
    const {
      minItemWidth = 200,
      gap = SPACING.md,
      fill = "fill",
      children,
      className,
      style: callerStyle,
      role,
      "aria-label": ariaLabel
    } = allProps;

    const gapUnits = resolveSpacing(gap);
    const gapMod = resolveSpacingModifier(gapUnits);
    const style: CssVarStyle = {};
    if (minItemWidth !== 200) {
      style["--nt-auto-grid-min"] = `${minItemWidth}px`;
    }
    if (gapMod.custom !== undefined) {
      style["--nt-flex-gap"] = gapMod.custom;
    }

    const mergedStyle: CssVarStyle | undefined =
      Object.keys(style).length > 0 || callerStyle
        ? { ...style, ...callerStyle }
        : undefined;

    return (
      <div
        ref={ref}
        role={role}
        aria-label={ariaLabel}
        className={joinClassNames(
          "nt-auto-grid",
          `nt-auto-grid--${fill}`,
          gapMod.token ? `nt-gap-${gapMod.token}` : gapMod.custom !== undefined && "nt-gap-custom",
          className
        )}
        style={mergedStyle}
      >
        {children}
      </div>
    );
  })
);

AutoGrid.displayName = "AutoGrid";
