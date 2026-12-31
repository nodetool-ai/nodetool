/**
 * EditButton
 *
 * A standardized edit/rename button.
 * Renders a semantic `<button>` styled via `@layer nt.components`.
 *
 * @example
 * <EditButton onClick={handleEdit} tooltip="Edit item" />
 */

import React, { memo, forwardRef, useCallback, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "./Tooltip.js";
import {
  DriveFileRenameOutlineIcon,
  EditNoteIcon,
  EditOutlinedIcon
} from "../icons.js";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";

export interface EditButtonProps {
  /**
   * Click handler
   */
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /**
   * Tooltip text
   * @default "Edit"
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
   * Button size
   * @default "small"
   */
  buttonSize?: "small" | "medium" | "large";
  /**
   * Icon variant
   * @default "edit"
   */
  iconVariant?: "edit" | "note" | "rename";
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
   * Inline styles
   */
  style?: CSSProperties;
  /**
   * Tab index for keyboard navigation
   * @default 0
   */
  tabIndex?: number;
}

export const EditButton = memo(
  forwardRef<HTMLButtonElement, EditButtonProps>((props, ref) => {
    const {
      onClick,
      tooltip,
      tooltipPlacement = "bottom",
      buttonSize = "small",
      iconVariant = "edit",
      nodrag = true,
      disabled = false,
      className,
      style,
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

    const tooltipText = tooltip ?? t("i18n-next85.uiPrimitives.edit");
    const Icon =
      iconVariant === "note"
        ? EditNoteIcon
        : iconVariant === "rename"
          ? DriveFileRenameOutlineIcon
          : EditOutlinedIcon;
    const iconSize = buttonSize === "small" ? "sm" : buttonSize === "medium" ? "md" : "lg";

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
            tabIndex={disabled ? -1 : tabIndex}
            aria-label={tooltipText}
            className={cn(
              "nt-action-icon-btn",
              `nt-action-icon-btn--size-${buttonSize}`,
              "nt-action-icon-btn--primary-hover",
              "edit-button",
              nodrag && editorClassNames.nodrag,
              className
            )}
            style={style}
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

EditButton.displayName = "EditButton";
