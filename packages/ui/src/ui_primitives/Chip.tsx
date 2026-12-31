/**
 * Chip Component
 *
 * A tag, count or filter pill rendered as semantic HTML styled via
 * `@layer nt.components`.
 */

import React, { forwardRef, type CSSProperties } from "react";
import { cn } from "../editor_ui/editorUtils.js";

const isDeleteKeyboardEvent = (event: React.KeyboardEvent): boolean =>
  event.key === "Backspace" || event.key === "Delete";

type ChipCssVars = CSSProperties & {
  "--nt-chip-color"?: string;
  "--nt-chip-contrast"?: string;
  "--nt-chip-accent"?: string;
};

export interface ChipProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "color"> {
  /** Content of the chip */
  label?: React.ReactNode;
  /** Visual variant */
  variant?: "filled" | "outlined";
  /** Size variant */
  size?: "small" | "medium";
  /** Semantic color variant */
  color?: "default" | "primary" | "secondary" | "success" | "warning" | "error" | "info";
  /** Leading icon element */
  icon?: React.ReactElement;
  /** Leading avatar element */
  avatar?: React.ReactElement;
  /** Custom delete icon */
  deleteIcon?: React.ReactElement;
  /** Clickable styling */
  clickable?: boolean;
  /** Disabled state */
  disabled?: boolean;
  /** Callback fired when the delete icon or Backspace/Delete is activated */
  onDelete?: (event: React.SyntheticEvent) => void;
  /** Skip focus when disabled */
  skipFocusWhenDisabled?: boolean;
  /**
   * Selected state of a filter or toggle chip. A selected chip takes its
   * `color` tone (primary when none is given), an unselected one stays
   * neutral, and a clickable chip announces the state as `aria-pressed`.
   */
  active?: boolean;
  /** Compact size for dense layouts */
  compact?: boolean;
  /**
   * A surface's own colour (a storyboard or script link) in place of a
   * palette `color`. Tints text, border and fill the way the palette tones do.
   */
  accent?: string;
  /** Render as another element, e.g. "span" or "a" */
  component?: React.ElementType;
  /** Link attributes when `component="a"` */
  href?: string;
  target?: string;
  rel?: string;
}

/**
 * Chip - A themed label/tag component
 */
export const Chip = forwardRef<HTMLDivElement, ChipProps>(
  (
    {
      color = "default",
      active,
      compact = false,
      accent,
      variant = "outlined",
      size,
      className,
      style,
      label,
      icon: iconProp,
      avatar: avatarProp,
      deleteIcon: deleteIconProp,
      clickable: clickableProp,
      disabled = false,
      component: ComponentProp,
      onClick,
      onDelete,
      onKeyDown,
      onKeyUp,
      tabIndex,
      skipFocusWhenDisabled = false,
      ...props
    },
    ref
  ) => {
    const tone =
      active === undefined
        ? color
        : active
          ? color === "default"
            ? "primary"
            : color
          : "default";
    const resolvedSize = compact ? "small" : (size ?? "medium");
    const pressed =
      active !== undefined && onClick !== undefined ? active : undefined;

    const isClickable =
      clickableProp !== false && onClick !== undefined
        ? true
        : Boolean(clickableProp);
    const isInteractive = isClickable || Boolean(onDelete);
    const Component: React.ElementType = ComponentProp ?? "div";
    const isNativeInteractive = Component === "button" || Component === "a";

    const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
      if (disabled) {
        return;
      }
      onClick?.(event);
    };

    const handleDeleteIconClick = (event: React.MouseEvent) => {
      event.stopPropagation();
      if (disabled) {
        return;
      }
      onDelete?.(event);
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.currentTarget === event.target) {
        if (onDelete && isDeleteKeyboardEvent(event)) {
          event.preventDefault();
        } else if (isClickable && !disabled && !isNativeInteractive) {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.click();
          } else if (event.key === " ") {
            event.preventDefault();
          }
        }
      }
      onKeyDown?.(event);
    };

    const handleKeyUp = (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.currentTarget === event.target && !disabled) {
        if (onDelete && isDeleteKeyboardEvent(event)) {
          onDelete(event);
        } else if (isClickable && !isNativeInteractive && event.key === " ") {
          event.currentTarget.click();
        }
      }
      onKeyUp?.(event);
    };

    let leading: React.ReactNode = null;
    if (avatarProp && React.isValidElement<{ className?: string }>(avatarProp)) {
      leading = React.cloneElement(avatarProp, {
        className: cn("nt-chip-avatar", avatarProp.props.className)
      });
    } else if (iconProp && React.isValidElement<{ className?: string }>(iconProp)) {
      leading = React.cloneElement(iconProp, {
        className: cn("nt-chip-icon", iconProp.props.className)
      });
    }

    let deleteIcon: React.ReactNode = null;
    if (onDelete) {
      if (
        deleteIconProp &&
        React.isValidElement<{ className?: string; onClick?: React.MouseEventHandler }>(
          deleteIconProp
        )
      ) {
        deleteIcon = React.cloneElement(deleteIconProp, {
          className: cn("nt-chip-delete-icon", deleteIconProp.props.className),
          onClick: handleDeleteIconClick
        });
      } else {
        deleteIcon = (
          <svg
            className="nt-chip-delete-icon"
            data-testid="CancelIcon"
            viewBox="0 0 24 24"
            aria-hidden="true"
            focusable="false"
            onClick={handleDeleteIconClick}
          >
            <path d="M12 2C6.47 2 2 6.47 2 12s4.47 10 10 10 10-4.47 10-10S17.53 2 12 2zm5 13.59L15.59 17 12 13.41 8.41 17 7 15.59 10.59 12 7 8.41 8.41 7 12 10.59 15.59 7 17 8.41 13.41 12 17 15.59z" />
          </svg>
        );
      }
    }

    const dynamicVars: ChipCssVars = {};
    if (accent !== undefined) {
      dynamicVars["--nt-chip-accent"] = accent;
    } else if (variant === "outlined" && tone === "primary") {
      // Dark primary.main sits below 4.5:1 on tinted dark surfaces; c_link
      // resolves to #93C5FD in dark and matches #2F62C4 in light.
      dynamicVars["--nt-chip-color"] = "var(--palette-c_link, var(--nt-color-primary))";
    } else if (variant === "filled" && tone !== "default" && tone !== "primary") {
      dynamicVars["--nt-chip-contrast"] = `var(--palette-${tone}-contrastText, var(--nt-color-primary-contrast))`;
    }
    const mergedStyle =
      Object.keys(dynamicVars).length > 0
        ? { ...dynamicVars, ...style }
        : style;

    const resolvedTabIndex = isInteractive
      ? disabled
        ? skipFocusWhenDisabled
          ? -1
          : -1
        : (tabIndex ?? 0)
      : tabIndex;

    return React.createElement(
      Component,
      {
        ref,
        role: isInteractive && !isNativeInteractive ? "button" : undefined,
        tabIndex: resolvedTabIndex,
        disabled: isNativeInteractive && disabled ? true : undefined,
        "aria-disabled": isInteractive && disabled ? "true" : undefined,
        "aria-pressed": pressed,
        "data-nt-tone": tone,
        "data-nt-variant": variant,
        "data-nt-size": resolvedSize,
        className: cn(
          "nt-chip",
          `nt-chip--${variant}`,
          `nt-chip--tone-${tone}`,
          resolvedSize === "small" && "nt-chip--size-small",
          active === true && "nt-chip--active",
          accent !== undefined && "nt-chip--accent",
          isClickable && "nt-chip--clickable",
          Boolean(onDelete) && "nt-chip--deletable",
          disabled && "nt-chip--disabled",
          className
        ),
        style: mergedStyle,
        onClick: onClick ? handleClick : undefined,
        onKeyDown: isInteractive || onKeyDown ? handleKeyDown : undefined,
        onKeyUp: isInteractive || onKeyUp ? handleKeyUp : undefined,
        ...props
      },
      leading,
      <span className="nt-chip-label">{label}</span>,
      deleteIcon
    );
  }
);

Chip.displayName = "Chip";
