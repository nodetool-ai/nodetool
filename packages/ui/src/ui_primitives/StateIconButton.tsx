/**
 * StateIconButton
 *
 * A versatile icon button that handles multiple states: loading, active, disabled.
 * Combines icon, tooltip, loading spinner, and state-based styling.
 * Renders a semantic `<button>` styled via `@layer nt.components` on the fast
 * path and falls back to MUI `IconButton` when `sx` or an Emotion `css-*`
 * className is passed.
 *
 * @example
 * <StateIconButton
 *   icon={<FilterIcon />}
 *   activeIcon={<FilterOffIcon />}
 *   tooltip="Toggle filter"
 *   isActive={isFilterActive}
 *   onClick={toggleFilter}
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
import { isString } from "../utils/typePredicates.js";
import { hasEmotionClassName } from "./Box.js";

export interface StateIconButtonProps {
  /**
   * Primary icon to display
   */
  icon: React.ReactNode;
  /**
   * Optional icon to display when active (falls back to icon if not provided)
   */
  activeIcon?: React.ReactNode;
  /**
   * Click handler
   */
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /**
   * Tooltip text (can be string or ReactNode for complex tooltips)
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
   * Button size
   * @default "small"
   */
  size?: "small" | "medium" | "large";
  /**
   * Whether the button is in a loading state
   * @default false
   */
  isLoading?: boolean;
  /**
   * Whether the button is in an active/selected state
   * @default false
   */
  isActive?: boolean;
  /**
   * Whether the button is disabled
   * @default false
   */
  disabled?: boolean;
  /**
   * Loading spinner size (defaults to button size - 6px)
   */
  loadingSize?: number;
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
   * Color variant for the button
   * @default "default"
   */
  color?:
    | "default"
    | "primary"
    | "secondary"
    | "error"
    | "warning"
    | "info"
    | "success";
  /**
   * Accessible label for the button
   */
  ariaLabel?: string;
  /**
   * Tab index for keyboard navigation
   * @default 0
   */
  tabIndex?: number;
}

const StateIconButtonMuiFallback = forwardRef<HTMLButtonElement, StateIconButtonProps>(
  (
    {
      icon,
      activeIcon,
      onClick,
      tooltip,
      tooltipPlacement = "bottom",
      size = "small",
      isLoading = false,
      isActive = false,
      disabled = false,
      loadingSize,
      nodrag = true,
      className,
      sx,
      color = "default",
      ariaLabel,
      tabIndex = 0
    },
    ref
  ) => {
    const theme = useTheme();

    const handleClick = useCallback(
      (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (!isLoading && !disabled) {
          onClick(e);
        }
      },
      [onClick, isLoading, disabled]
    );

    const spinnerSize =
      loadingSize || (size === "large" ? 24 : size === "medium" ? 20 : 16);

    const displayIcon = isLoading ? (
      <LoadingSpinner inline size={spinnerSize} color="inherit" />
    ) : isActive && activeIcon ? (
      activeIcon
    ) : (
      icon
    );

    const label = ariaLabel || (isString(tooltip) ? tooltip : undefined);

    const button = (
      <IconButton
        ref={ref}
        tabIndex={tabIndex}
        aria-label={label}
        aria-pressed={isActive}
        className={cn(
          "state-icon-button",
          isActive && "active",
          isLoading && "loading",
          nodrag && editorClassNames.nodrag,
          className
        )}
        onClick={handleClick}
        disabled={disabled || isLoading}
        size={size}
        color={isActive && color !== "default" ? color : "default"}
        sx={{
          transition: MOTION.fast,
          ...(isActive && {
            color:
              (color !== "default" ? theme.vars.palette[color]?.main : undefined) ||
              theme.vars.palette.primary.main,
            backgroundColor: `${
              (color !== "default" ? theme.vars.palette[color]?.main : undefined) ||
              theme.vars.palette.primary.main
            }1a`
          }),
          ...sx
        }}
      >
        {displayIcon}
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

StateIconButtonMuiFallback.displayName = "StateIconButtonMuiFallback";

export const StateIconButton = memo(
  forwardRef<HTMLButtonElement, StateIconButtonProps>((props, ref) => {
    const {
      icon,
      activeIcon,
      onClick,
      tooltip,
      tooltipPlacement = "bottom",
      size = "small",
      isLoading = false,
      isActive = false,
      disabled = false,
      loadingSize,
      nodrag = true,
      className,
      sx,
      color = "default",
      ariaLabel,
      tabIndex = 0
    } = props;

    const handleClick = useCallback(
      (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (!isLoading && !disabled) {
          onClick(e);
        }
      },
      [onClick, isLoading, disabled]
    );

    if (sx !== undefined || hasEmotionClassName(className)) {
      return <StateIconButtonMuiFallback ref={ref} {...props} />;
    }

    const spinnerSize =
      loadingSize || (size === "large" ? 24 : size === "medium" ? 20 : 16);

    const displayIcon = isLoading ? (
      <LoadingSpinner inline size={spinnerSize} color="inherit" />
    ) : isActive && activeIcon ? (
      activeIcon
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
        aria-pressed={isActive}
        aria-busy={isLoading || undefined}
        className={cn(
          "nt-state-icon-btn",
          `nt-state-icon-btn--size-${size}`,
          isActive && "nt-state-icon-btn--active",
          isActive && color !== "default" && `nt-state-icon-btn--tone-${color}`,
          "state-icon-button",
          isActive && "active",
          isLoading && "loading",
          nodrag && editorClassNames.nodrag,
          className
        )}
        onClick={handleClick}
        disabled={disabled || isLoading}
      >
        {displayIcon}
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

StateIconButton.displayName = "StateIconButton";
