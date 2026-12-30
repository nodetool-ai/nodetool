/**
 * Surface Component
 *
 * A semantic container for elevated or contained surfaces. Renders a plain
 * HTML element styled via `@layer nt.components`.
 */

import React, { memo, forwardRef, type CSSProperties } from "react";
import { cn } from "../editor_ui/editorUtils.js";
import { getSpacingPx } from "./spacing.js";
import { isNumber } from "../utils/typePredicates.js";

type SurfaceCssVars = CSSProperties & {
  "--nt-surface-padding"?: string;
};

export interface SurfaceProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Elevation level (0-4). 0 = flat with border, 1-4 = shadow depth */
  elevation?: 0 | 1 | 2 | 3 | 4;
  /** Padding (theme spacing units) */
  padding?: number | string;
  /** Border radius preset */
  rounded?: "none" | "small" | "medium" | "large";
  /** Whether to show a subtle border */
  bordered?: boolean;
  /** Background variant */
  background?: "default" | "paper" | "transparent";
  /** Render as another element, e.g. "section" or "article" */
  component?: React.ElementType;
  /** Remove border radius (alias for `rounded="none"`) */
  square?: boolean;
  /** Visual variant (`outlined` enables border) */
  variant?: "elevation" | "outlined";
}

/**
 * Surface - A themed container surface
 *
 * @example
 * <Surface bordered padding={2}>
 *   <Text>Content on a flat surface</Text>
 * </Surface>
 */
export const Surface = memo(
  forwardRef<HTMLDivElement, SurfaceProps>(
    (
      {
        elevation = 0,
        padding,
        rounded = "medium",
        bordered = false,
        background = "paper",
        className,
        style,
        component,
        square = false,
        variant,
        children,
        ...props
      },
      ref
    ) => {
      const effectiveRounded = square ? "none" : rounded;
      const effectiveBordered = bordered || variant === "outlined";
      const resolvedPadding =
        padding === undefined
          ? undefined
          : isNumber(padding)
            ? getSpacingPx(padding)
            : padding;
      const mergedStyle: SurfaceCssVars | undefined =
        resolvedPadding !== undefined
          ? { "--nt-surface-padding": resolvedPadding, ...style }
          : style;

      return React.createElement(
        component ?? "div",
        {
          ref,
          className: cn(
            "nt-surface",
            `nt-surface--bg-${background}`,
            `nt-surface--rounded-${effectiveRounded}`,
            `nt-surface--elevation-${elevation}`,
            effectiveBordered && "nt-surface--bordered",
            resolvedPadding !== undefined && "nt-surface--padded",
            className
          ),
          style: mergedStyle,
          ...props
        },
        children
      );
    }
  )
);

Surface.displayName = "Surface";
