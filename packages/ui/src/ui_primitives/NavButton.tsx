/**
 * NavButton
 *
 * A standardized navigation button with icon support.
 * Used for navigation between views, back buttons, and sidebar navigation.
 * Renders a semantic `<button>` styled via `@layer nt.components`.
 *
 * @example
 * <NavButton
 *   icon={<ArrowBackIcon />}
 *   label="Back to Dashboard"
 *   onClick={handleBack}
 * />
 */

import React, { forwardRef, memo } from "react";
import { Tooltip } from "./Tooltip.js";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";

export interface NavButtonProps {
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
   * Click handler
   */
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
  /**
   * Whether the button is disabled
   */
  disabled?: boolean;
  /**
   * Semantic color token (retained for prop compatibility)
   */
  color?:
    | "inherit"
    | "primary"
    | "secondary"
    | "success"
    | "error"
    | "info"
    | "warning";
  /**
   * Additional class name
   */
  className?: string;
  /**
   * Inline style overrides
   */
  style?: React.CSSProperties;
  /**
   * Tab index for keyboard navigation
   * @default 0
   */
  tabIndex?: number;
}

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
      style,
      tabIndex = 0,
      onClick,
      disabled,
      color: _color
    } = allProps;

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
              style={style}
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
        style={style}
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
