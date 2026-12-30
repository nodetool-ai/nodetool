/**
 * AutoGrid Component
 *
 * A responsive CSS grid that fills a row with as many columns of at least
 * `minItemWidth` as fit. Replaces hand-written
 * `repeat(auto-fill, minmax(Npx, 1fr))` grid declarations.
 */

import React, { forwardRef, memo } from "react";
import { Box as MuiBox } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import type { SxProps, Theme } from "@mui/material/styles";
import {
  type CssVarStyle,
  hasEmotionClassName,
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
  sx?: SxProps<Theme>;
  role?: string;
  "aria-label"?: string;
}

const MuiAutoGridFallback = forwardRef<HTMLDivElement, AutoGridProps>(
  (
    {
      minItemWidth = 200,
      gap = SPACING.md,
      fill = "fill",
      children,
      className,
      sx,
      role,
      "aria-label": ariaLabel
    },
    ref
  ) => {
    const theme = useTheme();
    return (
      <MuiBox
        ref={ref}
        className={className}
        role={role}
        aria-label={ariaLabel}
        sx={[
          {
            display: "grid",
            gridTemplateColumns: `repeat(auto-${fill}, minmax(min(100%, ${minItemWidth}px), 1fr))`,
            gap: theme.spacing(resolveSpacing(gap))
          },
          ...(Array.isArray(sx) ? sx : [sx])
        ]}
      >
        {children}
      </MuiBox>
    );
  }
);

MuiAutoGridFallback.displayName = "MuiAutoGridFallback";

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
      sx,
      role,
      "aria-label": ariaLabel
    } = allProps;

    if (sx !== undefined || hasEmotionClassName(className)) {
      return <MuiAutoGridFallback ref={ref} {...allProps} />;
    }

    const gapUnits = resolveSpacing(gap);
    const gapMod = resolveSpacingModifier(gapUnits);
    const style: CssVarStyle = {};
    if (minItemWidth !== 200) {
      style["--nt-auto-grid-min"] = `${minItemWidth}px`;
    }
    if (gapMod.custom !== undefined) {
      style["--nt-flex-gap"] = gapMod.custom;
    }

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
        style={Object.keys(style).length > 0 ? style : undefined}
      >
        {children}
      </div>
    );
  })
);

AutoGrid.displayName = "AutoGrid";
