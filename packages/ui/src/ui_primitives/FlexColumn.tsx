/**
 * FlexColumn Component
 *
 * A flexible vertical container with consistent gap spacing.
 * Eliminates repetitive `display: flex, flexDirection: column, gap` patterns.
 */

import React, { forwardRef } from "react";
import { Box as MuiBox, type BoxProps } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { isNumber } from "../utils/typePredicates.js";
import {
  type CssVarStyle,
  hasEmotionClassName,
  hasMuiSystemProps,
  joinClassNames,
  resolveSpacingModifier
} from "./Box.js";

export interface FlexColumnProps extends Omit<BoxProps, "display" | "flexDirection"> {
  /** Gap spacing between children (theme spacing units, e.g., 1 = 4px, 2 = 8px) */
  gap?: number;
  /** Padding (theme spacing units) */
  padding?: number | string;
  /** Align items horizontally */
  align?: "flex-start" | "center" | "flex-end" | "stretch" | "baseline";
  /** Justify content vertically */
  justify?:
    | "flex-start"
    | "center"
    | "flex-end"
    | "space-between"
    | "space-around"
    | "space-evenly";
  /** Enable wrapping of flex items */
  wrap?: boolean;
  /** Full width */
  fullWidth?: boolean;
  /** Full height */
  fullHeight?: boolean;
}

const ALIGN_CLASS: Readonly<Record<NonNullable<FlexColumnProps["align"]>, string | undefined>> = {
  "flex-start": "nt-align-start",
  center: "nt-align-center",
  "flex-end": "nt-align-end",
  stretch: undefined,
  baseline: "nt-align-baseline"
};

const JUSTIFY_CLASS: Readonly<
  Record<NonNullable<FlexColumnProps["justify"]>, string | undefined>
> = {
  "flex-start": undefined,
  center: "nt-justify-center",
  "flex-end": "nt-justify-end",
  "space-between": "nt-justify-between",
  "space-around": "nt-justify-around",
  "space-evenly": "nt-justify-evenly"
};

const FlexColumnMuiFallback = forwardRef<HTMLDivElement, FlexColumnProps>(
  (
    {
      gap = 0,
      padding,
      align = "stretch",
      justify = "flex-start",
      wrap = false,
      fullWidth = false,
      fullHeight = false,
      sx,
      children,
      ...props
    },
    ref
  ) => {
    const theme = useTheme();

    return (
      <MuiBox
        ref={ref}
        sx={[
          {
            display: "flex",
            flexDirection: "column",
            gap: theme.spacing(gap),
            padding: isNumber(padding) ? theme.spacing(padding) : padding,
            alignItems: align,
            justifyContent: justify,
            flexWrap: wrap ? "wrap" : "nowrap",
            width: fullWidth ? "100%" : undefined,
            height: fullHeight ? "100%" : undefined
          },
          // Compose caller sx as an array entry so the function form `(theme) =>
          // ({...})` is honored — spreading `...sx` silently dropped callbacks.
          ...(Array.isArray(sx) ? sx : [sx])
        ]}
        {...props}
      >
        {children}
      </MuiBox>
    );
  }
);

FlexColumnMuiFallback.displayName = "FlexColumnMuiFallback";

/**
 * FlexColumn - A vertical flex container with gap spacing
 */
export const FlexColumn = forwardRef<HTMLDivElement, FlexColumnProps>((allProps, ref) => {
  const {
    gap = 0,
    padding,
    align = "stretch",
    justify = "flex-start",
    wrap = false,
    fullWidth = false,
    fullHeight = false,
    sx,
    className,
    style,
    component,
    children,
    ...rest
  } = allProps;

  if (
    sx !== undefined ||
    hasEmotionClassName(className) ||
    hasMuiSystemProps(rest as Record<string, unknown>)
  ) {
    return <FlexColumnMuiFallback ref={ref} {...allProps} />;
  }

  const gapMod = resolveSpacingModifier(gap);
  const padMod = resolveSpacingModifier(padding);

  const gapClass =
    gapMod.token && gapMod.token !== "none"
      ? `nt-gap-${gapMod.token}`
      : gapMod.custom
        ? "nt-gap-custom"
        : undefined;

  const padClass = padMod.token
    ? `nt-pad-${padMod.token}`
    : padMod.custom
      ? "nt-pad-custom"
      : undefined;

  let mergedStyle: CssVarStyle | undefined = style as CssVarStyle | undefined;
  if (gapMod.custom !== undefined || padMod.custom !== undefined) {
    mergedStyle = {
      ...(gapMod.custom !== undefined ? { "--nt-flex-gap": gapMod.custom } : undefined),
      ...(padMod.custom !== undefined ? { "--nt-flex-pad": padMod.custom } : undefined),
      ...style
    };
  }

  return React.createElement(
    component ?? "div",
    {
      ref,
      className: joinClassNames(
        "nt-flex-column",
        gapClass,
        padClass,
        ALIGN_CLASS[align],
        JUSTIFY_CLASS[justify],
        wrap && "nt-flex-wrap",
        fullWidth && "nt-full-width",
        fullHeight && "nt-full-height",
        className
      ),
      style: mergedStyle,
      ...rest
    },
    children
  );
});

FlexColumn.displayName = "FlexColumn";
