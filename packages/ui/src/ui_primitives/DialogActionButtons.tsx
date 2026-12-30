/**
 * DialogActionButtons
 *
 * A standardized component for dialog confirm/cancel button pairs.
 * Provides consistent styling and behavior for dialog actions. Renders
 * semantic `<div class="nt-dialog-actions">` + `<button>` elements styled via
 * `@layer nt.components` on the fast path, falling back to MUI `Button` only
 * for buttons that pass `sx`, an Emotion `css-*` className, or MUI `classes`.
 *
 * @example
 * <DialogActionButtons
 *   onConfirm={handleSave}
 *   onCancel={handleClose}
 *   confirmText="Save"
 *   cancelText="Cancel"
 * />
 */

import React, { forwardRef, useCallback, memo } from "react";
import { useTranslation } from "react-i18next";
import { Button, ButtonProps } from "@mui/material";
import { ButtonSpinner } from "./ButtonSpinner.js";
import { MOTION } from "./tokens.js";
import { cn } from "../editor_ui/editorUtils.js";
import { hasEmotionClassName } from "./Box.js";

export interface DialogActionButtonsProps {
  /**
   * Callback when confirm button is clicked
   */
  onConfirm: () => void;
  /**
   * Callback when cancel button is clicked
   */
  onCancel: () => void;
  /**
   * Text for the confirm button
   * @default "Confirm"
   */
  confirmText?: string;
  /**
   * Text for the cancel button
   * @default "Cancel"
   */
  cancelText?: string;
  /**
   * Whether the confirm action is loading
   * @default false
   */
  isLoading?: boolean;
  /**
   * Whether the confirm button is disabled
   * @default false
   */
  confirmDisabled?: boolean;
  /**
   * Whether the cancel button is disabled
   * @default false
   */
  cancelDisabled?: boolean;
  /**
   * Keeps Cancel live while the confirm action loads, for an action that
   * Cancel stops.
   * @default false
   */
  cancelableWhileLoading?: boolean;
  /**
   * Variant for destructive actions (delete, remove)
   * @default false
   */
  destructive?: boolean;
  /**
   * Additional class name for the container
   */
  className?: string;
  /**
   * Additional props for the confirm button
   */
  confirmButtonProps?: Partial<ButtonProps>;
  /**
   * Additional props for the cancel button
   */
  cancelButtonProps?: Partial<ButtonProps>;
}

interface ActionBtnConfig {
  baseClassName: string;
  defaultColor: ButtonProps["color"];
  defaultVariant: ButtonProps["variant"];
  onClick: () => void;
  disabled: boolean;
  autoFocus?: boolean;
  ariaBusy?: boolean;
  startIcon?: React.ReactNode;
  label: string;
  extraProps?: Partial<ButtonProps>;
}

const renderActionButton = ({
  baseClassName,
  defaultColor,
  defaultVariant,
  onClick,
  disabled,
  autoFocus,
  ariaBusy,
  startIcon,
  label,
  extraProps
}: ActionBtnConfig) => {
  const needsMuiFallback =
    extraProps?.sx !== undefined ||
    hasEmotionClassName(extraProps?.className) ||
    extraProps?.classes !== undefined;

  if (needsMuiFallback) {
    return (
      <Button
        className={cn(baseClassName, extraProps?.className)}
        onClick={onClick}
        disabled={disabled}
        color={defaultColor}
        variant={defaultVariant}
        autoFocus={autoFocus}
        aria-busy={ariaBusy}
        sx={{ transition: MOTION.all }}
        {...extraProps}
        startIcon={startIcon}
      >
        {label}
      </Button>
    );
  }

  const {
    className: extraClassName,
    color = defaultColor,
    variant = defaultVariant,
    size = "medium",
    startIcon: _extraStartIcon,
    endIcon,
    type,
    href,
    sx: _sx,
    classes: _classes,
    // MUI Button / ButtonBase props stripped on semantic fast path
    disableElevation: _disableElevation,
    disableFocusRipple: _disableFocusRipple,
    disableRipple: _disableRipple,
    disableTouchRipple: _disableTouchRipple,
    centerRipple: _centerRipple,
    focusRipple: _focusRipple,
    TouchRippleProps: _touchRippleProps,
    touchRippleRef: _touchRippleRef,
    focusVisibleClassName: _focusVisibleClassName,
    action: _action,
    LinkComponent: _linkComponent,
    onFocusVisible: _onFocusVisible,
    loading: _loading,
    loadingIndicator: _loadingIndicator,
    loadingPosition: _loadingPosition,
    fullWidth: _fullWidth,
    ...rest
  } = extraProps ?? {};

  const resolvedVariant = variant ?? "text";
  const resolvedColor = color ?? "primary";

  const sharedClassName = cn(
    "nt-dialog-action-btn",
    `nt-dialog-action-btn--${resolvedVariant}`,
    `nt-dialog-action-btn--color-${resolvedColor}`,
    size !== "medium" && `nt-dialog-action-btn--size-${size}`,
    baseClassName,
    extraClassName
  );

  const innerContent = (
    <>
      {startIcon ? (
        <span className="nt-dialog-action-btn-icon">
          {startIcon}
        </span>
      ) : null}
      {label}
      {endIcon ? (
        <span className="nt-dialog-action-btn-icon">
          {endIcon}
        </span>
      ) : null}
    </>
  );

  if (href) {
    return (
      <a
        href={href}
        className={sharedClassName}
        onClick={onClick as unknown as React.MouseEventHandler<HTMLAnchorElement>}
        aria-disabled={disabled || undefined}
        aria-busy={ariaBusy}
        autoFocus={autoFocus}
      >
        {innerContent}
      </a>
    );
  }

  return (
    <button
      type={type ?? "button"}
      className={sharedClassName}
      onClick={onClick}
      disabled={disabled}
      autoFocus={autoFocus}
      aria-busy={ariaBusy}
      {...rest}
    >
      {innerContent}
    </button>
  );
};

/**
 * Standardized dialog action buttons for confirm/cancel pairs.
 * Handles loading states, disabled states, and destructive action styling.
 */
export const DialogActionButtons = memo(
  forwardRef<HTMLDivElement, DialogActionButtonsProps>(
    (
      {
        onConfirm,
        onCancel,
        confirmText,
        cancelText,
        isLoading = false,
        confirmDisabled = false,
        cancelDisabled = false,
        cancelableWhileLoading = false,
        destructive = false,
        className,
        confirmButtonProps,
        cancelButtonProps
      },
      ref
    ) => {
      const { t } = useTranslation();
      const resolvedConfirmText =
        confirmText ?? t("i18n-next103.dialogActionButtons.confirm");
      const resolvedCancelText =
        cancelText ?? t("i18n-next103.dialogActionButtons.cancel");

      const handleConfirm = useCallback(() => {
        if (!isLoading && !confirmDisabled) {
          onConfirm();
        }
      }, [onConfirm, isLoading, confirmDisabled]);

      const cancelHeld =
        cancelDisabled || (isLoading && !cancelableWhileLoading);
      const handleCancel = useCallback(() => {
        if (!cancelHeld) {
          onCancel();
        }
      }, [onCancel, cancelHeld]);

      const confirmStartIcon = isLoading ? (
        <ButtonSpinner size={confirmButtonProps?.size ?? "medium"} />
      ) : (
        confirmButtonProps?.startIcon
      );

      return (
        <div
          ref={ref}
          className={cn("nt-dialog-actions", "dialog-actions", className)}
        >
          {renderActionButton({
            baseClassName: "button-cancel",
            defaultColor: "inherit",
            defaultVariant: "text",
            onClick: handleCancel,
            disabled: cancelHeld,
            startIcon: cancelButtonProps?.startIcon,
            label: resolvedCancelText,
            extraProps: cancelButtonProps
          })}
          {renderActionButton({
            baseClassName: "button-confirm",
            defaultColor: destructive ? "error" : "primary",
            defaultVariant: "contained",
            onClick: handleConfirm,
            disabled: isLoading || confirmDisabled,
            autoFocus: true,
            ariaBusy: isLoading || undefined,
            startIcon: confirmStartIcon,
            label: resolvedConfirmText,
            extraProps: confirmButtonProps
          })}
        </div>
      );
    }
  )
);

DialogActionButtons.displayName = "DialogActionButtons";
