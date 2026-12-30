/**
 * RefreshButton
 *
 * A button for refresh/reset actions with optional loading state.
 * Used for refreshing data, resetting state, or retrying operations.
 * Renders a semantic `<button>` styled via `@layer nt.components` on the fast
 * path and falls back to MUI `IconButton` when `sx`, an Emotion `css-*`
 * className, or MUI `classes` is passed.
 *
 * @example
 * <RefreshButton
 *   onClick={handleRefresh}
 *   isLoading={isRefreshing}
 *   tooltip="Refresh data"
 * />
 */

import { forwardRef, memo } from "react";
import { useTranslation } from "react-i18next";
import { IconButton, IconButtonProps } from "@mui/material";
import { Tooltip } from "./Tooltip.js";
import { LoadingSpinner } from "./LoadingSpinner.js";
import { RefreshIcon, RestartAltIcon } from "../icons.js";
import { useTheme } from "@mui/material/styles";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";
import { MOTION } from "./tokens.js";
import { hasEmotionClassName } from "./Box.js";

export interface RefreshButtonProps
  extends Omit<IconButtonProps, "children"> {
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

const RefreshButtonMuiFallback = forwardRef<HTMLButtonElement, RefreshButtonProps>(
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
      sx,
      tabIndex = 0,
      ...props
    },
    ref
  ) => {
    const theme = useTheme();
    const { t } = useTranslation();
    const tooltipText = tooltip ?? t("i18n-next85.uiPrimitives.refresh");

    const sizeStyles =
      buttonSize === "large"
        ? {
            width: 44,
            height: 44,
            "--nt-icon-size": "26px",
            "& svg": { fontSize: 26 }
          }
        : buttonSize === "medium"
          ? {
              width: 36,
              height: 36,
              "--nt-icon-size": "22px",
              "& svg": { fontSize: 22 }
            }
          : {
              width: 28,
              height: 28,
              "--nt-icon-size": "18px",
              "& svg": { fontSize: 18 }
            };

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
              "refresh-button",
              nodrag && editorClassNames.nodrag,
              isLoading && "loading",
              className
            )}
            disabled={disabled || isLoading}
            aria-label={tooltipText}
            tabIndex={tabIndex}
            sx={{
              ...sizeStyles,
              color: theme.vars.palette.grey[300],
              transition: MOTION.all,
              ...(animateOnHover &&
                !isLoading && {
                  "&:hover": {
                    backgroundColor: theme.vars.palette.grey[800],
                    color: "var(--palette-primary-main)",
                    "& svg": {
                      transform: "rotate(180deg)"
                    }
                  },
                  "& svg": {
                    transition: MOTION.transform
                  }
                }),
              ...(!animateOnHover && {
                "&:hover": {
                  backgroundColor: theme.vars.palette.grey[800],
                  color: "var(--palette-primary-main)"
                }
              }),
              ...sx
            }}
            {...props}
          >
            {renderRefreshIcon(isLoading, iconVariant, buttonSize)}
          </IconButton>
        </span>
      </Tooltip>
    );
  }
);

RefreshButtonMuiFallback.displayName = "RefreshButtonMuiFallback";

/**
 * Refresh/reset button with loading state and animation.
 */
export const RefreshButton = memo(
  forwardRef<HTMLButtonElement, RefreshButtonProps>((allProps, ref) => {
    const {
      tooltip,
      isLoading = false,
      iconVariant = "refresh",
      tooltipPlacement = "top",
      nodrag = true,
      buttonSize = "small",
      animateOnHover = true,
      className,
      disabled,
      sx,
      tabIndex = 0,
      classes,
      type,
      // MUI IconButton / ButtonBase props stripped on semantic fast path
      color: _color,
      size: _size,
      edge: _edge,
      loading: _loading,
      loadingIndicator: _loadingIndicator,
      disableRipple: _disableRipple,
      disableFocusRipple: _disableFocusRipple,
      disableTouchRipple: _disableTouchRipple,
      centerRipple: _centerRipple,
      focusRipple: _focusRipple,
      TouchRippleProps: _touchRippleProps,
      touchRippleRef: _touchRippleRef,
      focusVisibleClassName: _focusVisibleClassName,
      action: _action,
      LinkComponent: _linkComponent,
      onFocusVisible: _onFocusVisible,
      ...rest
    } = allProps;

    const { t } = useTranslation();

    if (
      sx !== undefined ||
      hasEmotionClassName(className) ||
      classes !== undefined
    ) {
      return <RefreshButtonMuiFallback ref={ref} {...allProps} />;
    }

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
  })
);

RefreshButton.displayName = "RefreshButton";
