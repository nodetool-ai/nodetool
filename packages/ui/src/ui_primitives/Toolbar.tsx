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
import { Box, type BoxProps } from "./Box.js";
import { SPACING } from "./spacing.js";
import { CONTROL, ICON_SIZE } from "./tokens.js";

const EMOTION_CLASS_RE = /\bcss-[a-z0-9]+/i;

const MUI_SYSTEM_PROP_KEYS = new Set([
  "m", "mt", "mr", "mb", "ml", "mx", "my",
  "margin", "marginTop", "marginRight", "marginBottom", "marginLeft", "marginX", "marginY",
  "marginInline", "marginInlineStart", "marginInlineEnd", "marginBlock", "marginBlockStart", "marginBlockEnd",
  "p", "pt", "pr", "pb", "pl", "px", "py",
  "padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "paddingX", "paddingY",
  "paddingInline", "paddingInlineStart", "paddingInlineEnd", "paddingBlock", "paddingBlockStart", "paddingBlockEnd",
  "display", "overflow", "textOverflow", "visibility", "whiteSpace",
  "flexDirection", "flexWrap", "justifyContent", "alignItems", "alignContent",
  "order", "flex", "flexGrow", "flexShrink", "alignSelf", "gap", "rowGap", "columnGap",
  "gridColumn", "gridRow", "gridAutoFlow", "gridAutoColumns", "gridAutoRows",
  "gridTemplateColumns", "gridTemplateRows", "gridTemplateAreas", "gridArea",
  "width", "maxWidth", "minWidth", "height", "maxHeight", "minHeight", "boxSizing",
  "zIndex", "top", "right", "bottom", "left",
  "bgcolor", "border", "borderTop", "borderRight", "borderBottom", "borderLeft",
  "borderColor", "borderRadius", "boxShadow", "color",
  "fontFamily", "fontSize", "fontStyle", "fontWeight", "letterSpacing", "lineHeight",
  "textAlign", "textTransform", "typography"
]);

const hasEmotionClass = (className?: string): boolean =>
  typeof className === "string" && EMOTION_CLASS_RE.test(className);

const hasMuiSystemProps = (props: Record<string, unknown>): boolean => {
  for (const key of Object.keys(props)) {
    if (MUI_SYSTEM_PROP_KEYS.has(key) && props[key] !== undefined) {
      return true;
    }
  }
  return false;
};

/** Minimum bar height per density, px. `compact` holds 24-28px controls. */
export const TOOLBAR_HEIGHT = {
  compact: CONTROL.height.sm,
  normal: 40
} as const;

export type ToolbarDensity = keyof typeof TOOLBAR_HEIGHT;

export interface ToolbarProps extends Omit<BoxProps, "position"> {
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
      sx,
      className,
      component,
      children,
      ...props
    },
    ref
  ) => {
    const needsMuiFallback =
      sx !== undefined ||
      hasEmotionClass(className) ||
      hasMuiSystemProps(props as Record<string, unknown>);

    if (needsMuiFallback) {
      const edge = position === "top" ? "borderBottom" : "borderTop";
      return (
        <Box
          ref={ref}
          {...(component ? { component } : {})}
          className={className}
          sx={[
            {
              display: "flex",
              alignItems: "center",
              flexShrink: 0,
              boxSizing: "border-box",
              minHeight: TOOLBAR_HEIGHT[density],
              px: SPACING.md,
              gap: SPACING.sm,
              bgcolor: "background.paper",
              [edge]: bordered ? 1 : 0,
              borderColor: "divider"
            },
            ...(Array.isArray(sx) ? sx : [sx])
          ]}
          {...props}
        >
          {children}
        </Box>
      );
    }

    return React.createElement(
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
    );
  }
);

Toolbar.displayName = "Toolbar";

export type ToolbarGroupProps = BoxProps;

/** A cluster of related controls inside a `Toolbar`, tighter than the bar's own gap. */
export const ToolbarGroup = forwardRef<HTMLDivElement, ToolbarGroupProps>(
  ({ sx, className, component, children, ...props }, ref) => {
    const needsMuiFallback =
      sx !== undefined ||
      hasEmotionClass(className) ||
      hasMuiSystemProps(props as Record<string, unknown>);

    if (needsMuiFallback) {
      return (
        <Box
          ref={ref}
          {...(component ? { component } : {})}
          className={className}
          sx={[
            {
              display: "flex",
              alignItems: "center",
              gap: SPACING.xs,
              minWidth: 0
            },
            ...(Array.isArray(sx) ? sx : [sx])
          ]}
          {...props}
        >
          {children}
        </Box>
      );
    }

    return React.createElement(
      component ?? "div",
      {
        ref,
        className: cn("nt-toolbar-group", className),
        ...props
      },
      children
    );
  }
);

ToolbarGroup.displayName = "ToolbarGroup";

/**
 * A vertical rule between two `ToolbarGroup`s. It is as tall as a toolbar
 * icon at every bar height, so a compact bar shows the same rule as a
 * normal one.
 */
export const ToolbarDivider: React.FC<{ className?: string }> = ({
  className
}) => {
  if (hasEmotionClass(className)) {
    return (
      <Box
        role="separator"
        aria-orientation="vertical"
        className={className}
        sx={{
          alignSelf: "center",
          flexShrink: 0,
          height: ICON_SIZE.sm,
          borderLeft: 1,
          borderColor: "divider"
        }}
      />
    );
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      className={cn("nt-toolbar-divider", className)}
    />
  );
};

ToolbarDivider.displayName = "ToolbarDivider";
