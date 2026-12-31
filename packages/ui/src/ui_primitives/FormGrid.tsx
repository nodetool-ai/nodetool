/**
 * FormGrid Component
 *
 * A responsive CSS grid for form layouts: content column(s) plus a fixed
 * settings rail by default, stacking to one column on narrow viewports.
 */

import React, { forwardRef, type CSSProperties } from "react";
import { type CssVarStyle, joinClassNames } from "./Box.js";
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
  style?: CSSProperties;
}

const SUPPORTED_STACK_BREAKPOINTS = [600, 720, 860, 900, 1024] as const;

/** Snap a custom stackBelow value to the nearest supported CSS breakpoint preset. */
const resolveStackBreakpoint = (stackBelow: number): number => {
  let nearest: number = SUPPORTED_STACK_BREAKPOINTS[0];
  let bestDiff = Math.abs(stackBelow - nearest);
  for (const bp of SUPPORTED_STACK_BREAKPOINTS) {
    const diff = Math.abs(stackBelow - bp);
    if (diff < bestDiff) {
      bestDiff = diff;
      nearest = bp;
    }
  }
  return nearest;
};

/** One canonical step below the given spacing (xl → lg); floors at the smallest step. */
const stepDownSpacing = (units: number): SpacingStep => {
  const index = SPACING_STEPS.indexOf(snapSpacing(units));
  return SPACING_STEPS[Math.max(index - 1, 0)];
};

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
    style: callerStyle
  } = allProps;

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

  const mergedStyle: CssVarStyle | undefined =
    Object.keys(style).length > 0 || callerStyle
      ? { ...style, ...callerStyle }
      : undefined;

  const stackClass =
    stackBelow > 0 ? `nt-form-grid--stack-${resolveStackBreakpoint(stackBelow)}` : undefined;

  return (
    <div
      ref={ref}
      className={joinClassNames("nt-form-grid", stackClass, className)}
      style={mergedStyle}
    >
      {children}
    </div>
  );
});

FormGrid.displayName = "FormGrid";
