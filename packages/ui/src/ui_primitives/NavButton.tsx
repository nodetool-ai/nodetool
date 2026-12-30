/**
 * NavButton
 *
 * A standardized navigation button with icon support.
 * Used for navigation between views, back buttons, and sidebar navigation.
 * Renders a semantic `<button>` styled via `@layer nt.components` on the fast
 * path and falls back to MUI `Button` / `IconButton` when `sx` or an Emotion
 * `css-*` className is passed.
 *
 * @example
 * <NavButton
 *   icon={<ArrowBackIcon />}
 *   label="Back to Dashboard"
 *   onClick={handleBack}
 * />
 */

import React, { forwardRef, memo } from "react";
import { Button, ButtonProps, IconButton } from "@mui/material";
import { Tooltip } from "./Tooltip.js";
import { useTheme } from "@mui/material/styles";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";
import { MOTION } from "./tokens.js";
import { hasEmotionClassName } from "./Box.js";

// Common props shared between Button and IconButton
type CommonButtonProps = Pick<ButtonProps, "onClick" | "disabled" | "color">;

export interface NavButtonProps extends CommonButtonProps {
  /**
   * The icon to display
   */
  icon: React.ReactNode;
  /**
   * Label text (optional - if omitted, renders as icon-only button)
   */
  label?: string;
  /**
   * Tooltip text (used when label is not provided)
   */
  tooltip?: string;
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
   * Whether to add nodrag class for ReactFlow compatibility
   * @default true
   */
  nodrag?: boolean;
  /**
   * Whether the navigation item is currently active
   * @default false
   */
  active?: boolean;
  /**
   * Size variant
   * @default "medium"
   */
  navSize?: "small" | "medium" | "large";
  /**
   * Additional class name
   */
  className?: string;
  /**
   * Additional sx props
   */
  sx?: ButtonProps["sx"];
  /**
   * Tab index for keyboard navigation
   * @default 0
   */
  tabIndex?: number;
}

const NavButtonMuiFallback = forwardRef<HTMLButtonElement, NavButtonProps>(
  (
    {
      icon,
      label,
      tooltip,
      tooltipPlacement = "bottom",
      nodrag = true,
      active = false,
      navSize = "medium",
      className,
      sx,
      tabIndex = 0,
      ...props
    },
    ref
  ) => {
    const theme = useTheme();

    const sizeStyles =
      navSize === "small"
        ? {
            minWidth: label ? 80 : 32,
            height: 32,
            fontSize: theme.fontSizeSmaller
          }
        : navSize === "large"
          ? {
              minWidth: label ? 120 : 48,
              height: 48,
              fontSize: theme.fontSizeSmall
            }
          : {
              minWidth: label ? 100 : 40,
              height: 40,
              fontSize: theme.fontSizeSmall
            };

    const tooltipText = tooltip ?? label ?? "";

    const baseStyles = {
      color: active
        ? "var(--palette-primary-main)"
        : theme.vars.palette.grey[200],
      backgroundColor: active
        ? theme.vars.palette.grey[800]
        : "transparent",
      borderRadius: theme.rounded.lg,
      transition: MOTION.all,
      "&:hover": {
        backgroundColor: theme.vars.palette.grey[700],
        color: active
          ? "var(--palette-primary-light)"
          : theme.vars.palette.grey[0]
      },
      ...sizeStyles,
      ...sx
    };

    if (!label) {
      return (
        <Tooltip
          title={tooltipText}
          enterDelay={TOOLTIP_ENTER_DELAY}
          enterNextDelay={TOOLTIP_ENTER_NEXT_DELAY}
          placement={tooltipPlacement}
        >
          <span className="nt-action-icon-btn-wrap">
            <IconButton
              ref={ref}
              className={cn(
                "nav-button",
                nodrag && editorClassNames.nodrag,
                active && "active",
                className
              )}
              tabIndex={tabIndex}
              sx={baseStyles}
              onClick={props.onClick}
              disabled={props.disabled}
              aria-label={tooltipText}
            >
              {icon}
            </IconButton>
          </span>
        </Tooltip>
      );
    }

    const button = (
      <Button
        ref={ref}
        className={cn(
          "nav-button",
          nodrag && editorClassNames.nodrag,
          active && "active",
          className
        )}
        startIcon={icon}
        tabIndex={tabIndex}
        sx={{
          ...baseStyles,
          textTransform: "none",
          justifyContent: "flex-start",
          padding: theme.spacing(1.5, 3)
        }}
        {...props}
      >
        {label}
      </Button>
    );

    if (tooltip && tooltip !== label) {
      return (
        <Tooltip
          title={tooltipText}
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

NavButtonMuiFallback.displayName = "NavButtonMuiFallback";

/**
 * Standardized navigation button with icon and optional label.
 * Renders as icon-only button when no label is provided.
 */
export const NavButton = memo(
  forwardRef<HTMLButtonElement, NavButtonProps>((allProps, ref) => {
    const {
      icon,
      label,
      tooltip,
      tooltipPlacement = "bottom",
      nodrag = true,
      active = false,
      navSize = "medium",
      className,
      sx,
      tabIndex = 0,
      onClick,
      disabled,
      color: _color
    } = allProps;

    if (sx !== undefined || hasEmotionClassName(className)) {
      return <NavButtonMuiFallback ref={ref} {...allProps} />;
    }

    const tooltipText = tooltip ?? label ?? "";

    if (!label) {
      return (
        <Tooltip
          title={tooltipText}
          enterDelay={TOOLTIP_ENTER_DELAY}
          enterNextDelay={TOOLTIP_ENTER_NEXT_DELAY}
          placement={tooltipPlacement}
        >
          <span className="nt-action-icon-btn-wrap">
            <button
              ref={ref}
              type="button"
              className={cn(
                "nt-nav-btn",
                `nt-nav-btn--size-${navSize}`,
                active && "nt-nav-btn--active",
                "nav-button",
                nodrag && editorClassNames.nodrag,
                active && "active",
                className
              )}
              tabIndex={tabIndex}
              onClick={onClick}
              disabled={disabled}
              aria-label={tooltipText}
            >
              {icon}
            </button>
          </span>
        </Tooltip>
      );
    }

    const button = (
      <button
        ref={ref}
        type="button"
        className={cn(
          "nt-nav-btn",
          "nt-nav-btn--labeled",
          `nt-nav-btn--size-${navSize}`,
          active && "nt-nav-btn--active",
          "nav-button",
          nodrag && editorClassNames.nodrag,
          active && "active",
          className
        )}
        tabIndex={tabIndex}
        onClick={onClick}
        disabled={disabled}
      >
        <span className="nt-nav-btn-icon">
          {icon}
        </span>
        {label}
      </button>
    );

    // Only wrap in Tooltip if tooltip differs from label
    if (tooltip && tooltip !== label) {
      return (
        <Tooltip
          title={tooltipText}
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

NavButton.displayName = "NavButton";
