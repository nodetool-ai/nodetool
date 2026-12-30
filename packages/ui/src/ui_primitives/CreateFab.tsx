/**
 * CreateFab
 *
 * An extended Floating Action Button for create/add actions.
 * Used for creating new items like workflows, chats, folders, collections.
 * Renders a semantic `<button>` styled via `@layer nt.components` on the fast
 * path and falls back to MUI `Fab` when `sx`, an Emotion `css-*` className,
 * or MUI `classes` is passed.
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
import { Fab, FabProps } from "@mui/material";
import { Tooltip } from "./Tooltip.js";
import { AddOutlinedIcon } from "../icons.js";
import { useTheme } from "@mui/material/styles";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";
import { SHADOW } from "./tokens.js";
import { hasEmotionClassName } from "./Box.js";

export interface CreateFabProps extends Omit<FabProps, "children"> {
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
}

const CreateFabMuiFallback = forwardRef<HTMLButtonElement, CreateFabProps>(
  (
    {
      icon = <AddOutlinedIcon size="lg" />,
      label,
      tooltip,
      tooltipPlacement = "top",
      nodrag = true,
      fabColor = "primary",
      className,
      sx,
      ...props
    },
    ref
  ) => {
    const theme = useTheme();
    const { t } = useTranslation();

    const tooltipText = tooltip ?? label ?? t("i18n-next95.createFab.tooltip");

    const colorStyles =
      fabColor === "secondary"
        ? {
            backgroundColor: theme.vars.palette.secondary.main,
            color: theme.vars.palette.grey[0],
            "&:hover": {
              backgroundColor: theme.vars.palette.secondary.dark
            }
          }
        : fabColor === "default"
          ? {
              backgroundColor: theme.vars.palette.grey[700],
              color: theme.vars.palette.grey[100],
              "&:hover": {
                backgroundColor: theme.vars.palette.grey[600]
              }
            }
          : {
              backgroundColor: "var(--palette-primary-main)",
              color: theme.vars.palette.grey[0],
              "&:hover": {
                backgroundColor: "var(--palette-primary-dark)"
              }
            };

    return (
      <Tooltip
        title={tooltipText}
        enterDelay={TOOLTIP_ENTER_DELAY}
        enterNextDelay={TOOLTIP_ENTER_NEXT_DELAY}
        placement={tooltipPlacement}
      >
        <Fab
          ref={ref}
          className={cn(
            "create-fab",
            nodrag && editorClassNames.nodrag,
            className
          )}
          variant={label ? "extended" : "circular"}
          aria-label={tooltipText}
          sx={{
            ...colorStyles,
            textTransform: "none",
            fontWeight: 500,
            boxShadow: SHADOW(theme).md,
            "&:active": {
              boxShadow: SHADOW(theme).lg
            },
            ...sx
          }}
          {...props}
        >
          {icon}
          {label && (
            <span className="nt-create-fab-label">{label}</span>
          )}
        </Fab>
      </Tooltip>
    );
  }
);

CreateFabMuiFallback.displayName = "CreateFabMuiFallback";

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
      sx,
      classes,
      type,
      // MUI Fab / ButtonBase props stripped on semantic fast path
      color: _color,
      variant: _variant,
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
      return <CreateFabMuiFallback ref={ref} {...allProps} />;
    }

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
