/**
 * Toolbar
 *
 * The strip that sits above or below an editor surface: one height, one
 * padding, one gap, `background.paper` and a 1px `divider` rule on the edge
 * that faces the content. `StatusBar` is a bottom `Toolbar` with caption type.
 *
 * @example
 * <Toolbar>
 *   <ToolbarGroup>
 *     <ToolbarIconButton icon={<UndoIcon />} tooltip="Undo" />
 *     <ToolbarIconButton icon={<RedoIcon />} tooltip="Redo" />
 *   </ToolbarGroup>
 *   <ToolbarDivider />
 *   <ToolbarGroup>...</ToolbarGroup>
 * </Toolbar>
 */

import React, { forwardRef } from "react";
import { cn } from "../editor_ui/editorUtils.js";
import type { BoxProps } from "./Box.js";
import { CONTROL } from "./tokens.js";

/** Minimum bar height per density, px. `compact` holds 24-28px controls. */
export const TOOLBAR_HEIGHT = {
  compact: CONTROL.height.sm,
  normal: 40
} as const;

export type ToolbarDensity = keyof typeof TOOLBAR_HEIGHT;

export interface ToolbarProps extends BoxProps {
  /**
   * `top` rules the bottom edge, `bottom` rules the top edge.
   * @default "top"
   */
  position?: "top" | "bottom";
  /**
   * `normal` (40px) for editor tool bars, `compact` (28px) for slim strips
   * and status bars.
   * @default "normal"
   */
  density?: ToolbarDensity;
  /**
   * Draw the divider rule on the edge facing the content.
   * @default true
   */
  bordered?: boolean;
}

export const Toolbar = forwardRef<HTMLDivElement, ToolbarProps>(
  (
    {
      position = "top",
      density = "normal",
      bordered = true,
      className,
      component,
      children,
      ...props
    },
    ref
  ) =>
    React.createElement(
      component ?? "div",
      {
        ref,
        className: cn(
          "nt-toolbar",
          `nt-toolbar--density-${density}`,
          bordered &&
            (position === "top"
              ? "nt-toolbar--bordered-bottom"
              : "nt-toolbar--bordered-top"),
          className
        ),
        ...props
      },
      children
    )
);

Toolbar.displayName = "Toolbar";

export type ToolbarGroupProps = BoxProps;

/** A cluster of related controls inside a `Toolbar`, tighter than the bar's own gap. */
export const ToolbarGroup = forwardRef<HTMLDivElement, ToolbarGroupProps>(
  ({ className, component, children, ...props }, ref) =>
    React.createElement(
      component ?? "div",
      {
        ref,
        className: cn("nt-toolbar-group", className),
        ...props
      },
      children
    )
);

ToolbarGroup.displayName = "ToolbarGroup";

/**
 * A vertical rule between two `ToolbarGroup`s. It is as tall as a toolbar
 * icon at every bar height, so a compact bar shows the same rule as a
 * normal one.
 */
export const ToolbarDivider: React.FC<{ className?: string }> = ({
  className
}) => (
  <div
    role="separator"
    aria-orientation="vertical"
    className={cn("nt-toolbar-divider", className)}
  />
);

ToolbarDivider.displayName = "ToolbarDivider";
