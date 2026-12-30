/**
 * FloatingToolbar
 *
 * The bar that appears over a selection, a hovered card or a node: the same
 * surface as a menu (`menuPaperStyles`: overlay paper, divider frame,
 * `BORDER_RADIUS.lg`, `lg` elevation) holding a row of icon buttons. It owns
 * the look only; the caller positions it and decides when it shows.
 *
 * @example
 * <FloatingToolbar aria-label="Selection actions">
 *   <ToolbarIconButton icon={<CopyIcon />} tooltip="Duplicate" />
 * </FloatingToolbar>
 */

import React, { forwardRef } from "react";
import { Box as MuiBox } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import {
  type BoxProps,
  hasEmotionClassName,
  hasMuiSystemProps,
  joinClassNames
} from "./Box.js";
import { menuPaperStyles } from "./menuStyles.js";
import { SPACING } from "./spacing.js";
import { sxEntries } from "./tokens.js";

export interface FloatingToolbarProps extends BoxProps {
  /**
   * `horizontal` lays the controls out in a row, `vertical` in a column.
   * @default "horizontal"
   */
  orientation?: "horizontal" | "vertical";
}

const FloatingToolbarMuiFallback = forwardRef<
  HTMLDivElement,
  FloatingToolbarProps
>(({ orientation = "horizontal", sx, children, ...props }, ref) => {
  const theme = useTheme();
  return (
    <MuiBox
      ref={ref}
      role="toolbar"
      aria-orientation={orientation}
      sx={[
        {
          ...menuPaperStyles(theme),
          display: "flex",
          flexDirection: orientation === "vertical" ? "column" : "row",
          alignItems: "center",
          gap: SPACING.xs,
          p: SPACING.xs,
          boxSizing: "border-box"
        },
        ...sxEntries(sx)
      ]}
      {...props}
    >
      {children}
    </MuiBox>
  );
});

FloatingToolbarMuiFallback.displayName = "FloatingToolbarMuiFallback";

export const FloatingToolbar = forwardRef<HTMLDivElement, FloatingToolbarProps>(
  ({ orientation = "horizontal", sx, className, component, children, ...props }, ref) => {
    const needsMuiFallback =
      sx !== undefined ||
      hasEmotionClassName(className) ||
      hasMuiSystemProps(props as Record<string, unknown>);

    if (needsMuiFallback) {
      return (
        <FloatingToolbarMuiFallback
          ref={ref}
          orientation={orientation}
          sx={sx}
          className={className}
          {...(component ? { component } : {})}
          {...props}
        >
          {children}
        </FloatingToolbarMuiFallback>
      );
    }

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
