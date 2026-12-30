/**
 * Container Component
 *
 * A standardized container with consistent padding.
 * Renders semantic HTML styled via `@layer nt.components` when no `sx`,
 * Emotion `css-*` className, or MUI system props are passed, and delegates to
 * MUI Box otherwise.
 */

import React, { forwardRef } from "react";
import { Box as MuiBox, type BoxProps } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import {
  type CssVarStyle,
  hasEmotionClassName,
  hasMuiSystemProps,
  joinClassNames
} from "./Box.js";
import { getSpacingPx } from "./spacing.js";
import { TOKEN_BREAKPOINTS } from "../tokenSource.js";
import { isNumber, isString } from "../utils/typePredicates.js";

export interface ContainerProps extends BoxProps {
  /** Padding size variant */
  padding?: "none" | "compact" | "normal" | "comfortable" | "spacious" | number;
  /** Enable overflow scroll */
  scrollable?: boolean;
  /** Max width */
  maxWidth?: string | number;
  /** Center content horizontally */
  centered?: boolean;
}

const PADDING_VARIANTS = {
  none: 0,
  compact: 1,
  normal: 2,
  comfortable: 3,
  spacious: 4
} as const;

const BREAKPOINT_MAX_WIDTH: Readonly<Record<string, string>> = {
  xs: "0px",
  sm: `${TOKEN_BREAKPOINTS.sm}px`,
  md: `${TOKEN_BREAKPOINTS.md}px`,
  lg: `${TOKEN_BREAKPOINTS.lg}px`,
  xl: `${TOKEN_BREAKPOINTS.xl}px`
};

const MuiContainerFallback = forwardRef<HTMLDivElement, ContainerProps>(
  (
    {
      padding = "normal",
      scrollable = false,
      maxWidth,
      centered = false,
      sx,
      children,
      ...props
    },
    ref
  ) => {
    const theme = useTheme();
    const paddingValue = isNumber(padding) ? padding : PADDING_VARIANTS[padding];

    return (
      <MuiBox
        ref={ref}
        sx={[
          {
            padding: theme.spacing(paddingValue),
            overflow: scrollable ? "auto" : undefined,
            maxWidth,
            margin: centered ? "0 auto" : undefined
          },
          ...(Array.isArray(sx) ? sx : sx ? [sx] : [])
        ]}
        {...props}
      >
        {children}
      </MuiBox>
    );
  }
);

MuiContainerFallback.displayName = "MuiContainerFallback";

/**
 * Container - A standardized container with consistent padding
 */
export const Container = forwardRef<HTMLDivElement, ContainerProps>((allProps, ref) => {
  const {
    padding = "normal",
    scrollable = false,
    maxWidth,
    centered = false,
    component,
    className,
    style,
    sx,
    children,
    ...rest
  } = allProps;

  if (
    sx !== undefined ||
    hasEmotionClassName(className) ||
    hasMuiSystemProps(rest as Record<string, unknown>)
  ) {
    return <MuiContainerFallback ref={ref} {...allProps} />;
  }

  const isPreset = !isNumber(padding);
  const resolvedMaxWidth =
    maxWidth === undefined
      ? undefined
      : isString(maxWidth) && maxWidth in BREAKPOINT_MAX_WIDTH
        ? BREAKPOINT_MAX_WIDTH[maxWidth]
        : maxWidth;

  const mergedStyle: CssVarStyle | undefined =
    !isPreset || resolvedMaxWidth !== undefined || style
      ? {
          ...(!isPreset ? { "--nt-container-pad": getSpacingPx(padding) } : undefined),
          ...(resolvedMaxWidth !== undefined ? { maxWidth: resolvedMaxWidth } : undefined),
          ...style
        }
      : undefined;

  return React.createElement(
    component ?? "div",
    {
      ref,
      className: joinClassNames(
        "nt-container",
        isPreset ? `nt-container--pad-${padding}` : "nt-container--pad-custom",
        scrollable && "nt-container--scrollable",
        centered && "nt-container--centered",
        className
      ),
      style: mergedStyle,
      ...rest
    },
    children
  );
});

Container.displayName = "Container";
