/**
 * DeleteButton
 *
 * A standardized delete button with destructive styling.
 * Renders a semantic `<button>` styled via `@layer nt.components` on the fast
 * path and falls back to MUI `IconButton` when `sx` or an Emotion `css-*`
 * className is passed.
 *
 * @example
 * <DeleteButton onClick={handleDelete} tooltip="Delete item" />
 */

import React, { memo, forwardRef, useCallback, useMemo, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "@mui/material";
import { Tooltip } from "./Tooltip.js";
import { ClearIcon, DeleteOutlineIcon } from "../icons.js";
import { useTheme, SxProps, Theme } from "@mui/material/styles";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";
import { MOTION } from "./tokens.js";
import { isString } from "../utils/typePredicates.js";
import { iconButtonBoxSx } from "./ToolbarIconButton.js";
import { ButtonSpinner } from "./ButtonSpinner.js";
import { hasEmotionClassName } from "./Box.js";

export interface DeleteButtonProps {
  /**
   * Click handler
   */
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /**
   * Tooltip text or element
   * @default "Delete"
   */
  tooltip?: ReactNode;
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
   * @default "delete"
   */
  iconVariant?: "delete" | "clear" | "outline";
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
   * The delete is waiting on a response: the icon becomes the button
   * spinner and the button is disabled until it settles.
   */
  loading?: boolean;
  /**
   * Additional class name
   */
  className?: string;
  /**
   * Additional sx styles
   */
  sx?: SxProps<Theme>;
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

const renderDeleteIcon = (
  iconVariant: "delete" | "clear" | "outline",
  buttonSize: "small" | "medium" | "large"
) => {
  const mappedSize = buttonSize === "small" ? "sm" : buttonSize === "medium" ? "md" : "lg";
  if (iconVariant === "clear") {
    return <ClearIcon size={mappedSize} />;
  }
  if (iconVariant === "outline") {
    return <DeleteOutlineIcon size={mappedSize} />;
  }
  const iconSize = buttonSize === "small" ? 18 : buttonSize === "medium" ? 20 : 24;
  return <TrashIcon size={iconSize} />;
};

const DeleteButtonMuiFallback = forwardRef<HTMLButtonElement, DeleteButtonProps>(
  (
    {
      onClick,
      tooltip,
      tooltipPlacement = "bottom",
      buttonSize = "small",
      iconVariant = "delete",
      nodrag = true,
      disabled = false,
      loading = false,
      className,
      sx,
      tabIndex = 0,
      ariaLabel
    },
    ref
  ) => {
    const theme = useTheme();
    const { t } = useTranslation();

    const handleClick = useCallback(
      (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        onClick(e);
      },
      [onClick]
    );

    const buttonSx = useMemo(
      () => ({
        ...iconButtonBoxSx(buttonSize),
        color: "inherit",
        transition: MOTION.fast,
        "&:hover": {
          color: theme.vars?.palette?.error?.main ?? theme.palette.error.main,
          backgroundColor: `rgba(${theme.vars.palette.error.mainChannel} / 0.08)`,
          transform: "scale(1.1)"
        },
        ...sx
      }),
      [theme, sx, buttonSize]
    );

    const label =
      ariaLabel ||
      (isString(tooltip) ? tooltip : t("i18n-next85.uiPrimitives.delete"));

    const tooltipContent = tooltip ?? t("i18n-next85.uiPrimitives.delete");

    return (
      <Tooltip
        title={tooltipContent}
        enterDelay={TOOLTIP_ENTER_DELAY}
        enterNextDelay={TOOLTIP_ENTER_NEXT_DELAY}
        placement={tooltipPlacement}
      >
        <span className="nt-action-icon-btn-wrap">
          <IconButton
            ref={ref}
            tabIndex={tabIndex}
            aria-label={label}
            className={cn(
              "delete-button",
              nodrag && editorClassNames.nodrag,
              className
            )}
            onClick={handleClick}
            disabled={disabled}
            loading={loading}
            size={buttonSize}
            sx={buttonSx}
          >
            {renderDeleteIcon(iconVariant, buttonSize)}
          </IconButton>
        </span>
      </Tooltip>
    );
  }
);

DeleteButtonMuiFallback.displayName = "DeleteButtonMuiFallback";

export const DeleteButton = memo(
  forwardRef<HTMLButtonElement, DeleteButtonProps>((props, ref) => {
    const {
      onClick,
      tooltip,
      tooltipPlacement = "bottom",
      buttonSize = "small",
      iconVariant = "delete",
      nodrag = true,
      disabled = false,
      loading = false,
      className,
      sx,
      tabIndex = 0,
      ariaLabel
    } = props;

    const { t } = useTranslation();

    const handleClick = useCallback(
      (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        onClick(e);
      },
      [onClick]
    );

    if (sx !== undefined || hasEmotionClassName(className)) {
      return <DeleteButtonMuiFallback ref={ref} {...props} />;
    }

    const isDisabled = disabled || loading;
    const label =
      ariaLabel ||
      (isString(tooltip) ? tooltip : t("i18n-next85.uiPrimitives.delete"));
    const tooltipContent = tooltip ?? t("i18n-next85.uiPrimitives.delete");

    return (
      <Tooltip
        title={tooltipContent}
        enterDelay={TOOLTIP_ENTER_DELAY}
        enterNextDelay={TOOLTIP_ENTER_NEXT_DELAY}
        placement={tooltipPlacement}
      >
        <span className="nt-action-icon-btn-wrap">
          <button
            ref={ref}
            type="button"
            tabIndex={isDisabled ? -1 : tabIndex}
            aria-label={label}
            aria-busy={loading || undefined}
            className={cn(
              "nt-action-icon-btn",
              `nt-action-icon-btn--size-${buttonSize}`,
              "nt-action-icon-btn--delete",
              "delete-button",
              nodrag && editorClassNames.nodrag,
              className
            )}
            onClick={handleClick}
            disabled={isDisabled}
          >
            {loading ? (
              <ButtonSpinner size={buttonSize} />
            ) : (
              renderDeleteIcon(iconVariant, buttonSize)
            )}
          </button>
        </span>
      </Tooltip>
    );
  })
);

DeleteButton.displayName = "DeleteButton";

function TrashIcon({ size }: { size: number | string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} aria-hidden="true" fill="currentColor" viewBox="0 0 28 28">
      <g>
        <g>
          <g>
            <path fillRule="evenodd" d="M0 6.041a1 1 0 0 1 1-1h26a1 1 0 1 1 0 2H1a1 1 0 0 1-1-1Z" clipRule="evenodd" />
            <path fillRule="evenodd" d="M3.889 5.041a1 1 0 0 1 1 1v17.644c0 .254.16.63.56.98.39.34.887.54 1.329.54h14.444c.442 0 .938-.2 1.329-.54.4-.35.56-.726.56-.98V6.04a1 1 0 1 1 2 0v17.644c0 1.007-.562 1.89-1.245 2.486-.693.605-1.642 1.035-2.644 1.035H6.778c-1.002 0-1.951-.43-2.644-1.035-.683-.596-1.245-1.48-1.245-2.486V6.04a1 1 0 0 1 1-1Z" clipRule="evenodd" />
            <path fillRule="evenodd" d="M9.782 2.541c-.4.35-.56.726-.56.98v2.52a1 1 0 0 1-2 0v-2.52c0-1.007.562-1.89 1.246-2.487C9.16.43 10.108 0 11.11 0h5.778c1.002 0 1.95.43 2.643 1.034.684.596 1.246 1.48 1.246 2.487v2.52a1 1 0 1 1-2 0v-2.52c0-.254-.16-.63-.56-.98-.391-.34-.887-.541-1.33-.541H11.11c-.442 0-.938.2-1.329.541Zm1.329 8.801a1 1 0 0 1 1 1v7.562a1 1 0 1 1-2 0v-7.562a1 1 0 0 1 1-1Zm5.778 0a1 1 0 0 1 1 1v7.562a1 1 0 1 1-2 0v-7.562a1 1 0 0 1 1-1Z" clipRule="evenodd" />
          </g>
        </g>
      </g>
    </svg>
  );
}
