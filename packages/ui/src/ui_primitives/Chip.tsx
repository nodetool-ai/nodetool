/**
 * Chip Component
 *
 * A tag, count or filter pill. Renders semantic HTML styled via
 * `@layer nt.components` when no `sx`, Emotion className, or MUI slot overrides
 * are passed, and delegates to MUI Chip otherwise so caller `@layer mui` rules
 * are never overridden.
 */

import React, { forwardRef, type CSSProperties } from "react";
import { Chip as MuiChip, type ChipProps as MuiChipProps } from "@mui/material";
import { cn } from "../editor_ui/editorUtils.js";

const EMOTION_CLASS_RE = /\bcss-[a-z0-9]+/i;

const hasEmotionClass = (className?: string): boolean =>
  typeof className === "string" && EMOTION_CLASS_RE.test(className);

const isDeleteKeyboardEvent = (event: React.KeyboardEvent): boolean =>
  event.key === "Backspace" || event.key === "Delete";

type ChipCssVars = CSSProperties & {
  "--nt-chip-color"?: string;
  "--nt-chip-contrast"?: string;
  "--nt-chip-accent"?: string;
};

export interface ChipProps extends Omit<MuiChipProps, "color"> {
  /** Semantic color variant */
  color?: "default" | "primary" | "secondary" | "success" | "warning" | "error" | "info";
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
}

/**
 * Chip - A themed label/tag component
 *
 * @example
 * // Basic chip
 * <Chip label="Category" />
 *
 * @example
 * // Deletable chip
 * <Chip label="Tag" onDelete={handleDelete} />
 *
 * @example
 * // Active/selected state
 * <Chip label="Selected" active onClick={handleToggle} />
 *
 * @example
 * // Compact chip for dense layouts
 * <Chip label="v1.2" compact color="info" />
 *
 * @example
 * // With icon
 * <Chip label="Status" color="success" icon={<CheckIcon />} />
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
      sx,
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
      slots,
      slotProps,
      classes,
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

    const needsMuiFallback =
      sx !== undefined ||
      hasEmotionClass(className) ||
      slots !== undefined ||
      slotProps !== undefined ||
      classes !== undefined;

    if (needsMuiFallback) {
      // Height, radius, text and tone tints come from the theme's MuiChip
      // override (DESIGN.md "Chips and pills"), so compact only picks the size.
      return (
        <MuiChip
          ref={ref}
          color={tone}
          variant={variant}
          size={compact ? "small" : size}
          aria-pressed={pressed}
          className={className}
          style={style}
          label={label}
          icon={iconProp}
          avatar={avatarProp}
          deleteIcon={deleteIconProp}
          clickable={clickableProp}
          disabled={disabled}
          {...(ComponentProp ? { component: ComponentProp } : {})}
          onClick={onClick}
          onDelete={onDelete}
          onKeyDown={onKeyDown}
          onKeyUp={onKeyUp}
          tabIndex={tabIndex}
          skipFocusWhenDisabled={skipFocusWhenDisabled}
          slots={slots}
          slotProps={slotProps}
          classes={classes}
          sx={[
            active === true && { fontWeight: 500 },
            accent !== undefined && {
              color: accent,
              // color-mix takes any CSS colour, including the palette vars.
              borderColor: `color-mix(in srgb, ${accent} 50%, transparent)`,
              backgroundColor: `color-mix(in srgb, ${accent} 12%, transparent)`
            },
            ...(Array.isArray(sx) ? sx : [sx])
          ]}
          {...props}
        />
      );
    }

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
