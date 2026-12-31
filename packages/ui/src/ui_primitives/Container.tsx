/**
 * Container Component
 *
 * A standardized container with consistent padding rendered as semantic HTML
 * styled via `@layer nt.components`.
 */

import React, { forwardRef } from "react";
import {
  type BoxProps,
  type CssVarStyle,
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

const BREAKPOINT_MAX_WIDTH: Readonly<Record<string, string>> = {
  xs: "0px",
  sm: `${TOKEN_BREAKPOINTS.sm}px`,
  md: `${TOKEN_BREAKPOINTS.md}px`,
  lg: `${TOKEN_BREAKPOINTS.lg}px`,
  xl: `${TOKEN_BREAKPOINTS.xl}px`
};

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
    children,
    ...rest
  } = allProps;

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
