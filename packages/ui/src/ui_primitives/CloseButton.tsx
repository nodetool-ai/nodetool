/**
 * CloseButton
 *
 * A standardized close button for dialogs, panels, and popovers.
 * Renders a semantic `<button>` styled via `@layer nt.components` on the fast
 * path and falls back to MUI `IconButton` when `sx` or an Emotion `css-*`
 * className is passed.
 *
 * @example
 * <CloseButton onClick={handleClose} />
 */

import React, { memo, forwardRef, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "@mui/material";
import { ClearIcon, CloseOutlinedIcon } from "../icons.js";
import { useTheme, SxProps, Theme } from "@mui/material/styles";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";
import { Tooltip, tooltipWithShortcut } from "./Tooltip.js";
import { iconButtonBoxSx } from "./ToolbarIconButton.js";
import { hasEmotionClassName } from "./Box.js";

export interface CloseButtonProps {
  /**
   * Click handler
   */
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /**
   * Tooltip text
   * @default "Close"
   */
  tooltip?: string;
  /**
   * Keyboard shortcut shown in the tooltip, e.g. ["Esc"]
   */
  shortcut?: string[];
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
   * @default "close"
   */
  iconVariant?: "close" | "clear";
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

const CloseButtonMuiFallback = forwardRef<HTMLButtonElement, CloseButtonProps>(
  (
    {
      onClick,
      tooltip,
      shortcut,
      tooltipPlacement = "bottom",
      buttonSize = "small",
      iconVariant = "close",
      nodrag = true,
      disabled = false,
      className,
      sx,
      tabIndex = 0
    },
    ref
  ) => {
    const theme = useTheme();
    const { t } = useTranslation();
    const tooltipText = tooltip ?? t("i18n-next85.uiPrimitives.close");

    const handleClick = useCallback(
      (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        onClick(e);
      },
      [onClick]
    );

    const Icon = iconVariant === "clear" ? ClearIcon : CloseOutlinedIcon;
    const iconSize = buttonSize === "small" ? "sm" : buttonSize === "medium" ? "md" : "lg";

    return (
      <Tooltip
        title={tooltipWithShortcut(tooltipText, shortcut)}
        placement={tooltipPlacement}
      >
        <span className="nt-action-icon-btn-wrap">
          <IconButton
            ref={ref}
            tabIndex={tabIndex}
            aria-label={tooltipText}
            className={cn(
              "close-button",
              nodrag && editorClassNames.nodrag,
              className
            )}
            onClick={handleClick}
            disabled={disabled}
            size={buttonSize}
            sx={{
              ...iconButtonBoxSx(buttonSize),
              color: theme.vars.palette.text.secondary,
              "&:hover": {
                color: theme.vars.palette.text.primary,
                backgroundColor: theme.vars.palette.action.hover
              },
              ...sx
            }}
          >
            <Icon size={iconSize} />
          </IconButton>
        </span>
      </Tooltip>
    );
  }
);

CloseButtonMuiFallback.displayName = "CloseButtonMuiFallback";

export const CloseButton = memo(
  forwardRef<HTMLButtonElement, CloseButtonProps>((props, ref) => {
    const {
      onClick,
      tooltip,
      shortcut,
      tooltipPlacement = "bottom",
      buttonSize = "small",
      iconVariant = "close",
      nodrag = true,
      disabled = false,
      className,
      sx,
      tabIndex = 0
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
      return <CloseButtonMuiFallback ref={ref} {...props} />;
    }

    const tooltipText = tooltip ?? t("i18n-next85.uiPrimitives.close");
    const Icon = iconVariant === "clear" ? ClearIcon : CloseOutlinedIcon;
    const iconSize = buttonSize === "small" ? "sm" : buttonSize === "medium" ? "md" : "lg";

    return (
      <Tooltip
        title={tooltipWithShortcut(tooltipText, shortcut)}
        placement={tooltipPlacement}
      >
        <span className="nt-action-icon-btn-wrap">
          <button
            ref={ref}
            type="button"
            tabIndex={disabled ? -1 : tabIndex}
            aria-label={tooltipText}
            className={cn(
              "nt-action-icon-btn",
              `nt-action-icon-btn--size-${buttonSize}`,
              "close-button",
              nodrag && editorClassNames.nodrag,
              className
            )}
            onClick={handleClick}
            disabled={disabled}
          >
            <Icon size={iconSize} />
          </button>
        </span>
      </Tooltip>
    );
  })
);

CloseButton.displayName = "CloseButton";
