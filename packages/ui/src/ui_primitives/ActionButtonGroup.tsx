/**
 * ActionButtonGroup
 *
 * A flexible container for grouping action buttons with consistent spacing and layout.
 * Supports horizontal and vertical layouts, spacing variants, and responsive behavior.
 * Renders a semantic `<div role="group">` styled via `@layer nt.components` on the fast
 * path and falls back to MUI `Box` when `sx`, an Emotion `css-*` className, or a
 * dotted MUI palette color is passed.
 *
 * @example
 * <ActionButtonGroup>
 *   <StateIconButton icon={<SaveIcon />} onClick={handleSave} tooltip="Save" />
 *   <StateIconButton icon={<DeleteIcon />} onClick={handleDelete} tooltip="Delete" />
 * </ActionButtonGroup>
 */

import React, { forwardRef, memo } from "react";
import { Box } from "@mui/material";
import { useTheme, SxProps, Theme } from "@mui/material/styles";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";
import { getSpacingPx } from "./spacing.js";
import {
  hasEmotionClassName,
  isDottedPaletteColor,
  type CssVarStyle
} from "./Box.js";
import { isNumber } from "../utils/typePredicates.js";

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
   * Additional sx styles
   */
  sx?: SxProps<Theme>;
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

const ActionButtonGroupMuiFallback = forwardRef<
  HTMLDivElement,
  ActionButtonGroupProps
>(
  (
    {
      children,
      direction = "row",
      spacing = 1,
      justify = "flex-start",
      align = "center",
      wrap = false,
      fullWidth = false,
      nodrag = true,
      className,
      sx,
      padding,
      borderRadius,
      backgroundColor,
      border,
      divider = false,
      dividerColor,
      "aria-label": ariaLabel
    },
    ref
  ) => {
    const theme = useTheme();

    const childArray = (Array.isArray(children) ? children : [children])
      .flat()
      .filter(Boolean);

    const childrenWithDividers =
      divider && childArray.length > 1
        ? childArray.reduce<React.ReactNode[]>((acc, child, index) => {
            acc.push(child);
            if (index < childArray.length - 1) {
              acc.push(
                <Box
                  key={`divider-${index}`}
                  sx={{
                    width: direction === "row" ? "1px" : "100%",
                    height: direction === "row" ? "100%" : "1px",
                    backgroundColor:
                      dividerColor || theme.vars.palette.divider,
                    flexShrink: 0
                  }}
                />
              );
            }
            return acc;
          }, [])
        : childArray;

    return (
      <Box
        ref={ref}
        role="group"
        aria-label={ariaLabel}
        className={cn(
          "action-button-group",
          nodrag && editorClassNames.nodrag,
          className
        )}
        sx={{
          display: "flex",
          flexDirection: direction,
          gap: spacing,
          justifyContent: justify,
          alignItems: align,
          flexWrap: wrap ? "wrap" : "nowrap",
          width: fullWidth ? "100%" : "fit-content",
          ...(padding !== undefined && { padding }),
          ...(borderRadius !== undefined && { borderRadius }),
          ...(backgroundColor && { backgroundColor }),
          ...(border && { border }),
          ...sx
        }}
      >
        {divider ? childrenWithDividers : childArray}
      </Box>
    );
  }
);

ActionButtonGroupMuiFallback.displayName = "ActionButtonGroupMuiFallback";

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
      sx,
      padding,
      borderRadius,
      backgroundColor,
      border,
      divider = false,
      dividerColor,
      "aria-label": ariaLabel
    } = props;

    if (
      sx !== undefined ||
      hasEmotionClassName(className) ||
      isDottedPaletteColor(backgroundColor) ||
      isDottedPaletteColor(dividerColor)
    ) {
      return <ActionButtonGroupMuiFallback ref={ref} {...props} />;
    }

    // Array-based flatten works more reliably than Children.toArray in tests.
    const childArray = (Array.isArray(children) ? children : [children])
      .flat()
      .filter(Boolean);

    const dividerStyle: CssVarStyle | undefined = dividerColor
      ? { "--nt-abg-divider": dividerColor }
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
      dynamicStyle["--nt-abg-bg"] = backgroundColor;
    }
    if (border) {
      dynamicStyle["--nt-abg-border"] = border;
    }

    const hasDynamicStyle = Object.keys(dynamicStyle).length > 0;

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
        style={hasDynamicStyle ? dynamicStyle : undefined}
      >
        {divider ? childrenWithDividers : childArray}
      </div>
    );
  })
);

ActionButtonGroup.displayName = "ActionButtonGroup";
