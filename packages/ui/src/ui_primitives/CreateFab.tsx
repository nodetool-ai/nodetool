/**
 * CreateFab
 *
 * An extended Floating Action Button for create/add actions.
 * Used for creating new items like workflows, chats, folders, collections.
 * Renders a semantic `<button>` styled via `@layer nt.components`.
 *
 * @example
 * <CreateFab
 *   icon={<AddIcon />}
 *   label="New Workflow"
 *   onClick={handleCreate}
 * />
 */

import React, { forwardRef, memo } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "./Tooltip.js";
import { AddOutlinedIcon } from "../icons.js";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";

export interface CreateFabProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children" | "color"> {
  /**
   * The icon to display
   * @default <AddIcon />
   */
  icon?: React.ReactNode;
  /**
   * Label for extended variant
   */
  label?: string;
  /**
   * Tooltip text (used when label is not provided or for extended)
   */
  tooltip?: string;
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
   * FAB color variant
   * @default "primary"
   */
  fabColor?: "primary" | "secondary" | "default";
  /** Size variant */
  size?: "small" | "medium" | "large";
  /** Legacy compatibility props stripped before DOM. */
  color?: string;
  variant?: "circular" | "extended";
  disableRipple?: boolean;
  disableFocusRipple?: boolean;
  disableTouchRipple?: boolean;
}

/**
 * Extended Floating Action Button for create/add actions.
 * Renders as extended FAB when label is provided.
 */
export const CreateFab = memo(
  forwardRef<HTMLButtonElement, CreateFabProps>((allProps, ref) => {
    const {
      icon = <AddOutlinedIcon size="lg" />,
      label,
      tooltip,
      tooltipPlacement = "top",
      nodrag = true,
      fabColor = "primary",
      size,
      className,
      type,
      color: _color,
      variant: _variant,
      disableRipple: _disableRipple,
      disableFocusRipple: _disableFocusRipple,
      disableTouchRipple: _disableTouchRipple,
      ...rest
    } = allProps;

    const { t } = useTranslation();
    const tooltipText = tooltip ?? label ?? t("i18n-next95.createFab.tooltip");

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
              "nt-create-fab",
              label ? "nt-create-fab--extended" : "nt-create-fab--circular",
              `nt-create-fab--color-${fabColor}`,
              size && size !== "large" && `nt-create-fab--size-${size}`,
              "create-fab",
              nodrag && editorClassNames.nodrag,
              className
            )}
            aria-label={tooltipText}
            {...rest}
          >
            {icon}
            {label && (
              <span className="nt-create-fab-label">{label}</span>
            )}
          </button>
        </span>
      </Tooltip>
    );
  })
);

CreateFab.displayName = "CreateFab";
