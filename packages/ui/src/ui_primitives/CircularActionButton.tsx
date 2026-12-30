/**
 * CircularActionButton
 *
 * A circular action button with consistent styling for primary actions.
 * Combines icon, loading state, and circular background with hover effects.
 * Renders a semantic `<button>` styled via `@layer nt.components` on the fast
 * path and falls back to MUI `IconButton` when `sx` or an Emotion `css-*`
 * className is passed.
 *
 * @example
 * <CircularActionButton
 *   icon={<PlayArrowIcon />}
 *   onClick={handleRun}
 *   tooltip="Run workflow"
 * />
 */

import React, { memo, forwardRef, useCallback } from "react";
import { IconButton } from "@mui/material";
import { Tooltip } from "./Tooltip.js";
import { LoadingSpinner } from "./LoadingSpinner.js";
import { useTheme, SxProps, Theme } from "@mui/material/styles";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";
import { MOTION } from "./tokens.js";
import { isObjectLike, isString } from "../utils/typePredicates.js";
import { hasEmotionClassName, type CssVarStyle } from "./Box.js";

export interface CircularActionButtonProps {
  /**
   * Icon to display
   */
  icon: React.ReactNode;
  /**
   * Click handler
   */
  onClick: () => void;
  /**
   * Tooltip text
   */
  tooltip?: React.ReactNode;
  /**
   * Tooltip placement
   * @default "bottom"
   */
  tooltipPlacement?:
    | "top"
    | "bottom"
    | "left"
    | "right"
    | "bottom-end"
    | "bottom-start"
    | "left-end"
    | "left-start"
    | "right-end"
    | "right-start"
    | "top-end"
    | "top-start";
  /**
   * Button size in pixels
   * @default 32
   */
  size?: number;
  /**
   * Icon size in pixels (defaults to size - 14)
   */
  iconSize?: number;
  /**
   * Whether the button is in a loading state
   * @default false
   */
  isLoading?: boolean;
  /**
   * Loading spinner size (defaults to size - 16)
   */
  loadingSize?: number;
  /**
   * Whether the button is disabled
   * @default false
   */
  disabled?: boolean;
  /**
   * Background color
   * Can be a theme color key or a CSS color value
   * @default "primary"
   */
  backgroundColor?: string;
  /**
   * Hover background color
   * Can be a theme color key or a CSS color value
   */
  hoverBackgroundColor?: string;
  /**
   * Icon/text color
   * Can be a theme color key or a CSS color value
   */
  color?: string;
  /**
   * CSS position property
   * @default "relative"
   */
  position?: "relative" | "absolute" | "fixed" | "sticky";
  /**
   * CSS top property (for positioned elements)
   */
  top?: string | number;
  /**
   * CSS bottom property (for positioned elements)
   */
  bottom?: string | number;
  /**
   * CSS left property (for positioned elements)
   */
  left?: string | number;
  /**
   * CSS right property (for positioned elements)
   */
  right?: string | number;
  /**
   * CSS transform property (for positioned elements)
   */
  transform?: string;
  /**
   * CSS z-index property
   */
  zIndex?: number;
  /**
   * Opacity when visible
   * @default 1
   */
  opacity?: number;
  /**
   * Whether the button is visible (controls opacity and pointer events)
   * @default true
   */
  isVisible?: boolean;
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
   * Whether to disable ripple effect
   * @default false
   */
  disableRipple?: boolean;
  /**
   * Explicit aria-label for accessibility (required when tooltip is not a string)
   */
  ariaLabel?: string;
  /**
   * Tab index for keyboard navigation
   * @default 0
   */
  tabIndex?: number;
}

const TOKEN_COLOR_MAP: Readonly<Record<string, string>> = {
  primary: "var(--nt-color-primary)",
  "primary.main": "var(--nt-color-primary)",
  "primary.light": "color-mix(in srgb, var(--nt-color-primary) 75%, var(--nt-color-text))",
  "primary.dark": "color-mix(in srgb, var(--nt-color-primary) 80%, var(--nt-color-bg))",
  secondary: "var(--nt-color-secondary)",
  "secondary.main": "var(--nt-color-secondary)",
  error: "var(--nt-color-error)",
  "error.main": "var(--nt-color-error)",
  warning: "var(--nt-color-warning)",
  "warning.main": "var(--nt-color-warning)",
  success: "var(--nt-color-success)",
  "success.main": "var(--nt-color-success)",
  info: "var(--nt-color-info)",
  "info.main": "var(--nt-color-info)",
  "text.primary": "var(--nt-color-text)",
  "text.secondary": "var(--nt-color-text-secondary)",
  "background.default": "var(--nt-color-bg)",
  "background.paper": "var(--nt-color-surface)"
};

const PALETTE_PATH_PATTERN = /^[a-z][a-z0-9]*\.[a-z0-9_]+$/i;

const resolveTokenColor = (colorKey: string): string => {
  const mapped = TOKEN_COLOR_MAP[colorKey];
  if (mapped !== undefined) {
    return mapped;
  }
  if (PALETTE_PATH_PATTERN.test(colorKey)) {
    const [group, variant] = colorKey.split(".");
    return `var(--palette-${group}-${variant})`;
  }
  return colorKey;
};

/**
 * Resolves a `"group.variant"` palette path, or a top-level palette color's
 * `main` against MUI's theme vars palette (used only on MUI fallback).
 */
const getThemeColor = (theme: Theme, colorKey: string): string => {
  const [group, variant] = colorKey.split(".");
  const groupName = variant === undefined ? colorKey : group;
  const entry = Object.entries(theme.vars.palette).find(
    ([name]) => name === groupName
  )?.[1];
  if (!isObjectLike(entry)) {
    return colorKey;
  }
  const variantName = variant ?? "main";
  const color = Object.entries(entry).find(
    ([name]) => name === variantName
  )?.[1];
  return (isString(color) && color) || colorKey;
};

const CircularActionButtonMuiFallback = forwardRef<
  HTMLButtonElement,
  CircularActionButtonProps
>(
  (
    {
      icon,
      onClick,
      tooltip,
      tooltipPlacement = "bottom",
      size = 32,
      iconSize,
      isLoading = false,
      loadingSize,
      disabled = false,
      backgroundColor = "primary",
      hoverBackgroundColor,
      color,
      position = "relative",
      top,
      bottom,
      left,
      right,
      transform,
      zIndex,
      opacity = 1,
      isVisible = true,
      nodrag = true,
      className,
      sx,
      disableRipple = false,
      tabIndex = 0,
      ariaLabel
    },
    ref
  ) => {
    const theme = useTheme();

    const handleClick = useCallback(() => {
      if (!isLoading && !disabled) {
        onClick();
      }
    }, [onClick, isLoading, disabled]);

    const finalIconSize = iconSize || size - 14;
    const finalLoadingSize = loadingSize || size - 16;

    const bgColor = getThemeColor(theme, backgroundColor);
    const hoverBgColor = hoverBackgroundColor
      ? getThemeColor(theme, hoverBackgroundColor)
      : backgroundColor === "primary"
        ? theme.vars.palette.primary.light
        : theme.vars.palette.grey[400];
    const iconColor = color
      ? getThemeColor(theme, color)
      : backgroundColor === "primary"
        ? theme.vars.palette.common.black
        : theme.vars.palette.grey[0];

    const buttonStyles: SxProps<Theme> = {
      width: `${size}px`,
      height: `${size}px`,
      padding: 0,
      borderRadius: theme.rounded.circle,
      backgroundColor: bgColor,
      color: iconColor,
      transition: MOTION.all,
      position,
      ...(top !== undefined && { top }),
      ...(bottom !== undefined && { bottom }),
      ...(left !== undefined && { left }),
      ...(right !== undefined && { right }),
      ...(transform && { transform }),
      ...(zIndex !== undefined && { zIndex }),
      opacity: isVisible ? opacity : 0,
      pointerEvents: isVisible ? "auto" : "none",
      "&:hover": {
        backgroundColor: `${hoverBgColor} !important`
      },
      "&.disabled": {
        opacity: 0.7,
        cursor: "not-allowed"
      },
      "& svg": {
        fontSize: `${finalIconSize}px`
      },
      "& .MuiCircularProgress-root": {
        width: `${finalLoadingSize}px !important`,
        height: `${finalLoadingSize}px !important`,
        color: iconColor
      },
      ...sx
    };

    const displayContent = isLoading ? (
      <LoadingSpinner inline size={finalLoadingSize} />
    ) : (
      icon
    );

    const label = ariaLabel || (isString(tooltip) ? tooltip : undefined);

    const button = (
      <IconButton
        ref={ref}
        tabIndex={tabIndex}
        aria-label={label}
        className={cn(
          "circular-action-button",
          nodrag && editorClassNames.nodrag,
          (disabled || isLoading) && "disabled",
          className
        )}
        onClick={handleClick}
        disabled={disabled || isLoading}
        size="small"
        disableRipple={disableRipple}
        sx={buttonStyles}
      >
        {displayContent}
      </IconButton>
    );

    if (tooltip) {
      return (
        <Tooltip
          title={tooltip}
          enterDelay={TOOLTIP_ENTER_DELAY}
          enterNextDelay={TOOLTIP_ENTER_NEXT_DELAY}
          placement={tooltipPlacement}
        >
          <span className="nt-action-icon-btn-wrap">{button}</span>
        </Tooltip>
      );
    }

    return button;
  }
);

CircularActionButtonMuiFallback.displayName = "CircularActionButtonMuiFallback";

export const CircularActionButton = memo(
  forwardRef<HTMLButtonElement, CircularActionButtonProps>((props, ref) => {
    const {
      icon,
      onClick,
      tooltip,
      tooltipPlacement = "bottom",
      size = 32,
      iconSize,
      isLoading = false,
      loadingSize,
      disabled = false,
      backgroundColor = "primary",
      hoverBackgroundColor,
      color,
      position = "relative",
      top,
      bottom,
      left,
      right,
      transform,
      zIndex,
      opacity = 1,
      isVisible = true,
      nodrag = true,
      className,
      sx,
      tabIndex = 0,
      ariaLabel
    } = props;

    const handleClick = useCallback(() => {
      if (!isLoading && !disabled) {
        onClick();
      }
    }, [onClick, isLoading, disabled]);

    if (sx !== undefined || hasEmotionClassName(className)) {
      return <CircularActionButtonMuiFallback ref={ref} {...props} />;
    }

    const finalIconSize = iconSize || size - 14;
    const finalLoadingSize = loadingSize || size - 16;

    const bgColor = resolveTokenColor(backgroundColor);
    const hoverBgColor = hoverBackgroundColor
      ? resolveTokenColor(hoverBackgroundColor)
      : backgroundColor === "primary"
        ? "color-mix(in srgb, var(--nt-color-primary) 78%, var(--nt-color-text))"
        : "var(--nt-color-text-secondary)";
    const iconColor = color
      ? resolveTokenColor(color)
      : backgroundColor === "primary"
        ? "var(--palette-common-black, var(--nt-color-bg))"
        : "var(--nt-color-primary-contrast)";

    const inlineStyle: CssVarStyle = {
      width: `${size}px`,
      height: `${size}px`,
      position,
      ...(top !== undefined && { top }),
      ...(bottom !== undefined && { bottom }),
      ...(left !== undefined && { left }),
      ...(right !== undefined && { right }),
      ...(transform !== undefined && { transform }),
      ...(zIndex !== undefined && { zIndex }),
      opacity: isVisible ? opacity : 0,
      pointerEvents: isVisible ? "auto" : "none",
      "--nt-icon-size": `${finalIconSize}px`,
      "--nt-circular-bg": bgColor,
      "--nt-circular-hover-bg": hoverBgColor,
      "--nt-circular-color": iconColor
    };

    const displayContent = isLoading ? (
      <LoadingSpinner inline size={finalLoadingSize} color="inherit" />
    ) : (
      icon
    );

    const label = ariaLabel || (isString(tooltip) ? tooltip : undefined);

    const button = (
      <button
        ref={ref}
        type="button"
        tabIndex={tabIndex}
        aria-label={label}
        aria-busy={isLoading || undefined}
        className={cn(
          "nt-circular-action-btn",
          "circular-action-button",
          nodrag && editorClassNames.nodrag,
          (disabled || isLoading) && "disabled",
          className
        )}
        style={inlineStyle}
        onClick={handleClick}
        disabled={disabled || isLoading}
      >
        {displayContent}
      </button>
    );

    if (tooltip) {
      return (
        <Tooltip
          title={tooltip}
          enterDelay={TOOLTIP_ENTER_DELAY}
          enterNextDelay={TOOLTIP_ENTER_NEXT_DELAY}
          placement={tooltipPlacement}
        >
          <span className="nt-action-icon-btn-wrap">{button}</span>
        </Tooltip>
      );
    }

    return button;
  })
);

CircularActionButton.displayName = "CircularActionButton";
