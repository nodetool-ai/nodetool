/** @jsxImportSource @emotion/react */
/**
 * RefreshButton
 *
 * A button for refresh/reset actions with optional loading state.
 * Used for refreshing data, resetting state, or retrying operations.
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
        sx,
        tabIndex = 0,
        ...props
      },
      ref
    ) => {
      const theme = useTheme();
      const { t } = useTranslation();
      const tooltipText = tooltip ?? t("i18n-next85.uiPrimitives.refresh");

      const getIcon = () => {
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

      const getSizeStyles = () => {
        switch (buttonSize) {
          case "large":
            return {
              width: 44,
              height: 44,
              "--nt-icon-size": "26px",
              "& svg": { fontSize: 26 }
            };
          case "medium":
            return {
              width: 36,
              height: 36,
              "--nt-icon-size": "22px",
              "& svg": { fontSize: 22 }
            };
          default:
            return {
              width: 28,
              height: 28,
              "--nt-icon-size": "18px",
              "& svg": { fontSize: 18 }
            };
        }
      };

      return (
        <Tooltip
          title={tooltipText}
          enterDelay={TOOLTIP_ENTER_DELAY}
          enterNextDelay={TOOLTIP_ENTER_NEXT_DELAY}
          placement={tooltipPlacement}
        >
          <span>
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
                ...getSizeStyles(),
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
              {getIcon()}
            </IconButton>
          </span>
        </Tooltip>
      );
    }
  )
);

RefreshButton.displayName = "RefreshButton";
