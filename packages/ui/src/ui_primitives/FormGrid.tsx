/**
 * FormGrid Component
 *
 * A responsive CSS grid for form layouts: content column(s) plus a fixed
 * settings rail by default, stacking to one column on narrow viewports.
 */

import React, { forwardRef } from "react";
import { Box as MuiBox } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import type { SxProps, Theme } from "@mui/material/styles";
import { type CssVarStyle, hasEmotionClassName, joinClassNames } from "./Box.js";
import {
  SPACING,
  SPACING_STEPS,
  getSpacingPx,
  resolveSpacing,
  snapSpacing,
  type SpacingStep,
  type SpacingValue
} from "./spacing.js";

export interface FormGridProps {
  /** CSS grid-template-columns, default "minmax(0, 1fr) 260px" */
  columns?: string;
  /** Gap (SPACING units), default SPACING.xl (16px) */
  gap?: SpacingValue;
  /** Viewport width (px) below which the grid stacks to one column, default 860. 0 disables. */
  stackBelow?: number;
  children: React.ReactNode;
  className?: string;
  sx?: SxProps<Theme>;
}

const SUPPORTED_STACK_BREAKPOINTS = new Set([600, 720, 860, 900, 1024]);

/** One canonical step below the given spacing (xl → lg); floors at the smallest step. */
const stepDownSpacing = (units: number): SpacingStep => {
  const index = SPACING_STEPS.indexOf(snapSpacing(units));
  return SPACING_STEPS[Math.max(index - 1, 0)];
};

const MuiFormGridFallback = forwardRef<HTMLDivElement, FormGridProps>(
  (
    {
      columns = "minmax(0, 1fr) 260px",
      gap = SPACING.xl,
      stackBelow = 860,
      children,
      className,
      sx
    },
    ref
  ) => {
    const theme = useTheme();
    const gapUnits = resolveSpacing(gap);

    return (
      <MuiBox
        ref={ref}
        className={className}
        sx={[
          {
            display: "grid",
            gridTemplateColumns: columns,
            gap: theme.spacing(gapUnits),
            alignItems: "start",
            ...(stackBelow > 0 && {
              [`@media (max-width: ${stackBelow}px)`]: {
                gridTemplateColumns: "minmax(0, 1fr)",
                gap: theme.spacing(stepDownSpacing(gapUnits))
              }
            })
          },
          ...(Array.isArray(sx) ? sx : [sx])
        ]}
      >
        {children}
      </MuiBox>
    );
  }
);

MuiFormGridFallback.displayName = "MuiFormGridFallback";

/**
 * FormGrid - A responsive form grid
 */
export const FormGrid = forwardRef<HTMLDivElement, FormGridProps>((allProps, ref) => {
  const {
    columns = "minmax(0, 1fr) 260px",
    gap = SPACING.xl,
    stackBelow = 860,
    children,
    className,
    sx
  } = allProps;

  const hasCustomBreakpoint =
    stackBelow > 0 && !SUPPORTED_STACK_BREAKPOINTS.has(stackBelow);

  if (sx !== undefined || hasEmotionClassName(className) || hasCustomBreakpoint) {
    return <MuiFormGridFallback ref={ref} {...allProps} />;
  }

  const gapUnits = resolveSpacing(gap);
  const stackedGapUnits = stepDownSpacing(gapUnits);
  const style: CssVarStyle = {};
  if (columns !== "minmax(0, 1fr) 260px") {
    style["--nt-form-grid-cols"] = columns;
  }
  if (gapUnits !== SPACING.xl) {
    style["--nt-form-grid-gap"] = getSpacingPx(gapUnits);
    style["--nt-form-grid-gap-stacked"] = getSpacingPx(stackedGapUnits);
  }

  return (
    <div
      ref={ref}
      className={joinClassNames(
        "nt-form-grid",
        stackBelow > 0 && `nt-form-grid--stack-${stackBelow}`,
        className
      )}
      style={Object.keys(style).length > 0 ? style : undefined}
    >
      {children}
    </div>
  );
});

FormGrid.displayName = "FormGrid";
