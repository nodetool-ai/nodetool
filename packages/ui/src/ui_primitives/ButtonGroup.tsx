/**
 * ButtonGroup Component
 *
 * Groups related buttons together in a shared visual container.
 * Renders a semantic `<div role="group">` styled via `@layer nt.components`.
 */

import React, { memo } from "react";
import { cn } from "../editor_ui/editorUtils.js";

export interface ButtonGroupProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "color"> {
  /** Size variant */
  size?: "small" | "medium" | "large";
  /** Compact mode with tighter spacing */
  compact?: boolean;
  /** Full width group */
  fullWidth?: boolean;
  /** Orientation */
  orientation?: "horizontal" | "vertical";
  /** Visual variant */
  variant?: "text" | "outlined" | "contained";
  /** Color tone */
  color?: "inherit" | "primary" | "secondary" | "error" | "info" | "success" | "warning";
  /** Disabled state */
  disabled?: boolean;
  /** Legacy compatibility props stripped before DOM. */
  disableElevation?: boolean;
  disableFocusRipple?: boolean;
  disableRipple?: boolean;
}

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
    children,
    disableElevation: _disableElevation,
    disableFocusRipple: _disableFocusRipple,
    disableRipple: _disableRipple,
    ...rest
  } = allProps;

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
