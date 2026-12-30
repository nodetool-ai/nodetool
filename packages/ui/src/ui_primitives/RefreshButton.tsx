/**
 * RefreshButton
 *
 * A button for refresh/reset actions with optional loading state.
 * Used for refreshing data, resetting state, or retrying operations.
 * Renders a semantic `<button>` styled via `@layer nt.components`.
 *
 * @example
 * <RefreshButton
 *   onClick={handleRefresh}
 *   isLoading={isRefreshing}
 *   tooltip="Refresh data"
 * />
 */

import React, { forwardRef, memo } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "./Tooltip.js";
import { LoadingSpinner } from "./LoadingSpinner.js";
import { RefreshIcon, RestartAltIcon } from "../icons.js";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";

export interface RefreshButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children" | "color"> {
  /**
   * Tooltip text
   * @default "Refresh"
   */
  tooltip?: string;
  /**
   * Whether the refresh action is in progress
   * @default false
   */
  isLoading?: boolean;
  /**
   * Icon variant
   * - "refresh": Standard refresh icon
   * - "reset": Reset/restart icon
   * @default "refresh"
   */
  iconVariant?: "refresh" | "reset";
  /**
   * Tooltip placement
   * @default "top"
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
   * Button size
   * @default "small"
   */
  buttonSize?: "small" | "medium" | "large";
  /**
   * Whether to animate the icon on hover
   * @default true
   */
  animateOnHover?: boolean;
  /**
   * Tab index for keyboard navigation
   * @default 0
   */
  tabIndex?: number;
  /** Retained for prop compatibility */
  color?: string;
  /** Retained for prop compatibility */
  size?: "small" | "medium" | "large";
  /** Retained for prop compatibility */
  edge?: "start" | "end" | false;
}

const renderRefreshIcon = (
  isLoading: boolean,
  iconVariant: "refresh" | "reset",
  buttonSize: "small" | "medium" | "large"
) => {
  if (isLoading) {
    return (
      <LoadingSpinner
        inline
        size={buttonSize === "large" ? 22 : buttonSize === "medium" ? 18 : 16}
        color="inherit"
      />
    );
  }
  return iconVariant === "reset" ? <RestartAltIcon /> : <RefreshIcon />;
};

/**
 * Refresh/reset button with loading state and animation.
 */
export const RefreshButton = memo(
  forwardRef<HTMLButtonElement, RefreshButtonProps>(
    (
      {
        tooltip,
        isLoading = false,
        iconVariant = "refresh",
        tooltipPlacement = "top",
        nodrag = true,
        buttonSize = "small",
        animateOnHover = true,
        className,
        disabled,
        tabIndex = 0,
        type,
        color: _color,
        size: _size,
        edge: _edge,
        ...rest
      },
      ref
    ) => {
      const { t } = useTranslation();
      const tooltipText = tooltip ?? t("i18n-next85.uiPrimitives.refresh");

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
              type={type ?? "button"}
              className={cn(
                "nt-refresh-btn",
                `nt-refresh-btn--size-${buttonSize}`,
                animateOnHover && !isLoading && "nt-refresh-btn--animate",
                "refresh-button",
                nodrag && editorClassNames.nodrag,
                isLoading && "loading",
                className
              )}
              disabled={disabled || isLoading}
              aria-busy={isLoading || undefined}
              aria-label={tooltipText}
              tabIndex={tabIndex}
              {...rest}
            >
              {renderRefreshIcon(isLoading, iconVariant, buttonSize)}
            </button>
          </span>
        </Tooltip>
      );
    }
  )
);

RefreshButton.displayName = "RefreshButton";
