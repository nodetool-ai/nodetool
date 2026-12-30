/**
 * ButtonGroup Component
 *
 * Groups related buttons together in a shared visual container.
 * Renders a semantic `<div role="group">` styled via `@layer nt.components`
 * on the fast path and falls back to MUI `ButtonGroup` when `sx`, an Emotion
 * `css-*` className, or MUI `classes` is passed.
 */

import React, { memo } from "react";
import {
  ButtonGroup as MuiButtonGroup,
  ButtonGroupProps as MuiButtonGroupProps
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { cn } from "../editor_ui/editorUtils.js";
import { hasEmotionClassName } from "./Box.js";

export interface ButtonGroupProps
  extends Omit<MuiButtonGroupProps, "size"> {
  /** Size variant */
  size?: "small" | "medium" | "large";
  /** Compact mode with tighter spacing */
  compact?: boolean;
  /** Full width group */
  fullWidth?: boolean;
}

const ButtonGroupMuiFallback: React.FC<ButtonGroupProps> = ({
  size = "medium",
  compact = false,
  fullWidth = false,
  sx,
  children,
  ...props
}) => {
  const theme = useTheme();

  return (
    <MuiButtonGroup
      size={compact ? "small" : size}
      fullWidth={fullWidth}
      sx={{
        ...(compact && {
          "& .MuiButton-root": {
            py: 0.5,
            px: 1,
            fontSize: theme.fontSizeSmall,
            minWidth: "auto"
          }
        }),
        ...sx
      }}
      {...props}
    >
      {children}
    </MuiButtonGroup>
  );
};

ButtonGroupMuiFallback.displayName = "ButtonGroupMuiFallback";

/**
 * ButtonGroup - A themed group of related buttons
 *
 * @example
 * <ButtonGroup>
 *   <EditorButton>Left</EditorButton>
 *   <EditorButton>Right</EditorButton>
 * </ButtonGroup>
 */
const ButtonGroupInternal: React.FC<ButtonGroupProps> = (allProps) => {
  const {
    size = "medium",
    compact = false,
    fullWidth = false,
    orientation = "horizontal",
    variant = "outlined",
    color = "primary",
    disabled = false,
    className,
    sx,
    classes,
    children,
    // MUI ButtonGroup props stripped on semantic fast path
    disableElevation: _disableElevation,
    disableFocusRipple: _disableFocusRipple,
    disableRipple: _disableRipple,
    ...rest
  } = allProps;

  if (
    sx !== undefined ||
    hasEmotionClassName(className) ||
    classes !== undefined
  ) {
    return <ButtonGroupMuiFallback {...allProps} />;
  }

  const resolvedSize = compact ? "small" : size;

  return (
    <div
      role="group"
      className={cn(
        "nt-button-group",
        `nt-button-group--${orientation}`,
        `nt-button-group--${variant}`,
        `nt-button-group--size-${resolvedSize}`,
        `nt-button-group--color-${color}`,
        compact && "nt-button-group--compact",
        fullWidth && "nt-button-group--full-width",
        disabled && "nt-button-group--disabled",
        className
      )}
      aria-disabled={disabled || undefined}
      {...rest}
    >
      {children}
    </div>
  );
};

export const ButtonGroup = memo(ButtonGroupInternal);
ButtonGroup.displayName = "ButtonGroup";
