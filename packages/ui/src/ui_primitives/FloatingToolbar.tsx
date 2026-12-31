/**
 * FloatingToolbar
 *
 * The bar that appears over a selection, a hovered card or a node: the same
 * surface as a menu (overlay paper, divider frame, `BORDER_RADIUS.lg`, `lg`
 * elevation) holding a row of icon buttons. It owns the look only; the caller
 * positions it and decides when it shows.
 *
 * @example
 * <FloatingToolbar aria-label="Selection actions">
 *   <ToolbarIconButton icon={<CopyIcon />} tooltip="Duplicate" />
 * </FloatingToolbar>
 */

import React, { forwardRef } from "react";
import { type BoxProps, joinClassNames } from "./Box.js";

export interface FloatingToolbarProps extends BoxProps {
  /**
   * `horizontal` lays the controls out in a row, `vertical` in a column.
   * @default "horizontal"
   */
  orientation?: "horizontal" | "vertical";
}

export const FloatingToolbar = forwardRef<HTMLDivElement, FloatingToolbarProps>(
  ({ orientation = "horizontal", className, component, children, ...props }, ref) => {
    return React.createElement(
      component ?? "div",
      {
        ref,
        role: "toolbar",
        "aria-orientation": orientation,
        className: joinClassNames(
          "nt-floating-toolbar",
          orientation === "vertical" && "nt-floating-toolbar--vertical",
          className
        ),
        ...props
      },
      children
    );
  }
);

FloatingToolbar.displayName = "FloatingToolbar";
