/**
 * DownloadButton
 *
 * A standardized download button.
 * Renders a semantic `<button>` styled via `@layer nt.components` on the fast
 * path and falls back to MUI `Button` / `IconButton` when `sx` or an Emotion
 * `css-*` className is passed.
 *
 * @example
 * <DownloadButton onClick={handleDownload} tooltip="Download file" />
 */

import React, { memo, forwardRef, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { IconButton, Button } from "@mui/material";
import { Tooltip } from "./Tooltip.js";
import { LoadingSpinner } from "./LoadingSpinner.js";
import { DownloadIcon, FileDownloadIcon } from "../icons.js";
import { useTheme, SxProps, Theme } from "@mui/material/styles";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";
import { iconButtonBoxSx } from "./ToolbarIconButton.js";
import { hasEmotionClassName } from "./Box.js";

export interface DownloadButtonProps {
  /**
   * Click handler
   */
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /**
   * Tooltip text
   * @default "Download"
   */
  tooltip?: string;
  /**
   * Button label (renders as text button when provided)
   */
  label?: string;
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
  buttonSize?: "small" | "medium" | "large";
  /**
   * Icon variant
   * @default "download"
   */
  iconVariant?: "download" | "file";
  /**
   * Whether to add nodrag class for ReactFlow compatibility
   * @default true
   */
  nodrag?: boolean;
  /**
   * Whether the button is disabled
   */
  disabled?: boolean;
  /**
   * Whether the download is in progress
   */
  isLoading?: boolean;
  /**
   * Additional class name
   */
  className?: string;
  /**
   * Additional sx styles
   */
  sx?: SxProps<Theme>;
  /**
   * Tab index for keyboard navigation
   * @default 0
   */
  tabIndex?: number;
}

const DownloadButtonMuiFallback = forwardRef<HTMLButtonElement, DownloadButtonProps>(
  (
    {
      onClick,
      tooltip,
      label,
      tooltipPlacement = "bottom",
      buttonSize = "small",
      iconVariant = "download",
      nodrag = true,
      disabled = false,
      isLoading = false,
      className,
      sx,
      tabIndex = 0
    },
    ref
  ) => {
    const theme = useTheme();
    const { t } = useTranslation();
    const tooltipText = tooltip ?? t("i18n-next85.uiPrimitives.download");

    const handleClick = useCallback(
      (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (!isLoading) {
          onClick(e);
        }
      },
      [onClick, isLoading]
    );

    const Icon = iconVariant === "file" ? FileDownloadIcon : DownloadIcon;
    const iconSize = buttonSize === "small" ? "sm" : buttonSize === "medium" ? "md" : "lg";

    const content = isLoading ? (
      <LoadingSpinner inline size={buttonSize === "small" ? 16 : 20} color="inherit" />
    ) : (
      <Icon size={iconSize} />
    );

    if (label) {
      return (
        <Tooltip
          title={tooltipText}
          enterDelay={TOOLTIP_ENTER_DELAY}
          enterNextDelay={TOOLTIP_ENTER_NEXT_DELAY}
          placement={tooltipPlacement}
        >
          <span className="nt-action-icon-btn-wrap">
            <Button
              ref={ref}
              tabIndex={tabIndex}
              aria-label={tooltipText}
              className={cn(
                "download-button",
                nodrag && editorClassNames.nodrag,
                className
              )}
              onClick={handleClick}
              disabled={disabled || isLoading}
              size={buttonSize}
              startIcon={content}
              sx={{
                color: theme.vars.palette.grey[300],
                "&:hover": {
                  color: theme.vars.palette.primary.main,
                  backgroundColor: `rgba(${theme.vars.palette.primary.mainChannel} / 0.08)`
                },
                ...sx
              }}
            >
              {label}
            </Button>
          </span>
        </Tooltip>
      );
    }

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
            tabIndex={tabIndex}
            aria-label={tooltipText}
            className={cn(
              "download-button",
              nodrag && editorClassNames.nodrag,
              className
            )}
            onClick={handleClick}
            disabled={disabled || isLoading}
            size={buttonSize}
            sx={{
              ...iconButtonBoxSx(buttonSize),
              color: theme.vars.palette.text.secondary,
              "&:hover": {
                color: theme.vars.palette.primary.main,
                backgroundColor: `rgba(${theme.vars.palette.primary.mainChannel} / 0.08)`
              },
              ...sx
            }}
          >
            {content}
          </IconButton>
        </span>
      </Tooltip>
    );
  }
);

DownloadButtonMuiFallback.displayName = "DownloadButtonMuiFallback";

export const DownloadButton = memo(
  forwardRef<HTMLButtonElement, DownloadButtonProps>((props, ref) => {
    const {
      onClick,
      tooltip,
      label,
      tooltipPlacement = "bottom",
      buttonSize = "small",
      iconVariant = "download",
      nodrag = true,
      disabled = false,
      isLoading = false,
      className,
      sx,
      tabIndex = 0
    } = props;

    const { t } = useTranslation();

    const handleClick = useCallback(
      (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (!isLoading) {
          onClick(e);
        }
      },
      [onClick, isLoading]
    );

    if (sx !== undefined || hasEmotionClassName(className)) {
      return <DownloadButtonMuiFallback ref={ref} {...props} />;
    }

    const tooltipText = tooltip ?? t("i18n-next85.uiPrimitives.download");
    const isDisabled = disabled || isLoading;
    const Icon = iconVariant === "file" ? FileDownloadIcon : DownloadIcon;
    const iconSize = buttonSize === "small" ? "sm" : buttonSize === "medium" ? "md" : "lg";

    const content = isLoading ? (
      <LoadingSpinner inline size={buttonSize === "small" ? 16 : 20} color="inherit" />
    ) : (
      <Icon size={iconSize} />
    );

    if (label) {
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
              tabIndex={isDisabled ? -1 : tabIndex}
              aria-label={tooltipText}
              aria-busy={isLoading || undefined}
              className={cn(
                "nt-action-text-btn",
                `nt-action-text-btn--size-${buttonSize}`,
                "download-button",
                nodrag && editorClassNames.nodrag,
                className
              )}
              onClick={handleClick}
              disabled={isDisabled}
            >
              <span className="nt-action-text-btn-icon">
                {content}
              </span>
              {label}
            </button>
          </span>
        </Tooltip>
      );
    }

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
            tabIndex={isDisabled ? -1 : tabIndex}
            aria-label={tooltipText}
            aria-busy={isLoading || undefined}
            className={cn(
              "nt-action-icon-btn",
              `nt-action-icon-btn--size-${buttonSize}`,
              "nt-action-icon-btn--primary-hover",
              "download-button",
              nodrag && editorClassNames.nodrag,
              className
            )}
            onClick={handleClick}
            disabled={isDisabled}
          >
            {content}
          </button>
        </span>
      </Tooltip>
    );
  })
);

DownloadButton.displayName = "DownloadButton";
