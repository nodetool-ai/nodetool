/**
 * ActionButtonGroup
 *
 * A flexible container for grouping action buttons with consistent spacing and layout.
 * Supports horizontal and vertical layouts, spacing variants, and responsive behavior.
 * Renders a semantic `<div role="group">` styled via `@layer nt.components`.
 *
 * @example
 * <ActionButtonGroup>
 *   <StateIconButton icon={<SaveIcon />} onClick={handleSave} tooltip="Save" />
 *   <StateIconButton icon={<DeleteIcon />} onClick={handleDelete} tooltip="Delete" />
 * </ActionButtonGroup>
 */

import React, { forwardRef, memo, type CSSProperties } from "react";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";
import { getSpacingPx } from "./spacing.js";
import type { CssVarStyle } from "./Box.js";
import { isNumber } from "../utils/typePredicates.js";

const PALETTE_COLOR_MAP: Readonly<Record<string, string>> = {
  divider: "var(--nt-color-divider)",
  "background.default": "var(--nt-color-bg)",
  "background.paper": "var(--nt-color-surface)",
  "action.hover": "var(--nt-color-action-hover)",
  "action.selected": "var(--nt-color-action-selected)",
  "primary.main": "var(--nt-color-primary)",
  "secondary.main": "var(--nt-color-secondary)",
  "error.main": "var(--nt-color-error)",
  "warning.main": "var(--nt-color-warning)",
  "success.main": "var(--nt-color-success)",
  "info.main": "var(--nt-color-info)"
};

const resolveCssColor = (color: string): string => PALETTE_COLOR_MAP[color] ?? color;

export interface ActionButtonGroupProps {
  /**
   * Child buttons/components to group
   */
  children: React.ReactNode;
  /**
   * Layout direction
   * @default "row"
   */
  direction?: "row" | "column";
  /**
   * Spacing between items (theme spacing units)
   * @default 1
   */
  spacing?: number;
  /**
   * Justify content (flex justify-content property)
   * @default "flex-start"
   */
  justify?:
    | "flex-start"
    | "center"
    | "flex-end"
    | "space-between"
    | "space-around"
    | "space-evenly";
  /**
   * Align items (flex align-items property)
   * @default "center"
   */
  align?: "flex-start" | "center" | "flex-end" | "stretch" | "baseline";
  /**
   * Whether items should wrap to the next line
   * @default false
   */
  wrap?: boolean;
  /**
   * Whether the group should take full width
   * @default false
   */
  fullWidth?: boolean;
  /**
   * Whether to add nodrag class for ReactFlow compatibility
   * @default true
   */
  nodrag?: boolean;
  /**
   * Additional class name
   */
  className?: string;
  /**
   * Inline styles
   */
  style?: CSSProperties;
  /**
   * Padding inside the group (theme spacing units)
   */
  padding?: number | string;
  /**
   * Border radius (theme spacing units)
   */
  borderRadius?: number | string;
  /**
   * Background color
   */
  backgroundColor?: string;
  /**
   * Border
   */
  border?: string;
  /**
   * Add dividers between items
   * @default false
   */
  divider?: boolean;
  /**
   * Divider color
   */
  dividerColor?: string;
  /**
   * ARIA label for the group
   */
  "aria-label"?: string;
}

export const ActionButtonGroup = memo(
  forwardRef<HTMLDivElement, ActionButtonGroupProps>((props, ref) => {
    const {
      children,
      direction = "row",
      spacing = 1,
      justify = "flex-start",
      align = "center",
      wrap = false,
      fullWidth = false,
      nodrag = true,
      className,
      style,
      padding,
      borderRadius,
      backgroundColor,
      border,
      divider = false,
      dividerColor,
      "aria-label": ariaLabel
    } = props;

    // Array-based flatten works more reliably than Children.toArray in tests.
    const childArray = (Array.isArray(children) ? children : [children])
      .flat()
      .filter(Boolean);

    const dividerStyle: CssVarStyle | undefined = dividerColor
      ? { "--nt-abg-divider": resolveCssColor(dividerColor) }
      : undefined;

    const childrenWithDividers =
      divider && childArray.length > 1
        ? childArray.reduce<React.ReactNode[]>((acc, child, index) => {
            acc.push(child);
            if (index < childArray.length - 1) {
              acc.push(
                <div
                  key={`divider-${index}`}
                  className="nt-action-button-group-divider"
                  style={dividerStyle}
                />
              );
            }
            return acc;
          }, [])
        : childArray;

    const dynamicStyle: CssVarStyle = {};
    if (spacing !== 1) {
      dynamicStyle["--nt-abg-gap"] = getSpacingPx(spacing);
    }
    if (padding !== undefined) {
      dynamicStyle["--nt-abg-pad"] = isNumber(padding)
        ? getSpacingPx(padding)
        : padding;
    }
    if (borderRadius !== undefined) {
      dynamicStyle["--nt-abg-radius"] = isNumber(borderRadius)
        ? getSpacingPx(borderRadius)
        : borderRadius;
    }
    if (backgroundColor) {
      dynamicStyle["--nt-abg-bg"] = resolveCssColor(backgroundColor);
    }
    if (border) {
      dynamicStyle["--nt-abg-border"] = border;
    }

    const mergedStyle: CssVarStyle | undefined =
      Object.keys(dynamicStyle).length > 0 || style
        ? { ...dynamicStyle, ...style }
        : undefined;

    return (
      <div
        ref={ref}
        role="group"
        aria-label={ariaLabel}
        className={cn(
          "nt-action-button-group",
          direction === "column" && "nt-action-button-group--column",
          justify !== "flex-start" && `nt-action-button-group--justify-${justify}`,
          align !== "center" && `nt-action-button-group--align-${align}`,
          wrap && "nt-action-button-group--wrap",
          fullWidth && "nt-action-button-group--full-width",
          "action-button-group",
          nodrag && editorClassNames.nodrag,
          className
        )}
        style={mergedStyle}
      >
        {divider ? childrenWithDividers : childArray}
      </div>
    );
  })
);

ActionButtonGroup.displayName = "ActionButtonGroup";
