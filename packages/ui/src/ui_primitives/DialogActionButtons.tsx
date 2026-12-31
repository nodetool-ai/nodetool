/**
 * DialogActionButtons
 *
 * A standardized component for dialog confirm/cancel button pairs.
 * Provides consistent styling and behavior for dialog actions. Renders
 * semantic `<div class="nt-dialog-actions">` + `<button>` elements styled via
 * `@layer nt.components`.
 */

import React, { forwardRef, useCallback, memo, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { ButtonSpinner } from "./ButtonSpinner.js";
import { cn } from "../editor_ui/editorUtils.js";

export type DialogActionButtonColor =
  | "inherit"
  | "primary"
  | "secondary"
  | "success"
  | "error"
  | "info"
  | "warning";

export type DialogActionButtonVariant = "text" | "outlined" | "contained";

export interface DialogActionButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "color"> {
  color?: DialogActionButtonColor;
  variant?: DialogActionButtonVariant;
  size?: "small" | "medium" | "large";
  startIcon?: React.ReactNode;
  endIcon?: React.ReactNode;
  href?: string;
  fullWidth?: boolean;
  disableElevation?: boolean;
  disableRipple?: boolean;
  disableFocusRipple?: boolean;
  disableTouchRipple?: boolean;
}

export interface DialogActionButtonsProps {
  /** Callback when confirm button is clicked */
  onConfirm: () => void;
  /** Callback when cancel button is clicked */
  onCancel: () => void;
  /** Text for the confirm button @default "Confirm" */
  confirmText?: string;
  /** Text for the cancel button @default "Cancel" */
  cancelText?: string;
  /** Whether the confirm action is loading @default false */
  isLoading?: boolean;
  /** Whether the confirm button is disabled @default false */
  confirmDisabled?: boolean;
  /** Whether the cancel button is disabled @default false */
  cancelDisabled?: boolean;
  /**
   * Keeps Cancel live while the confirm action loads, for an action that
   * Cancel stops.
   * @default false
   */
  cancelableWhileLoading?: boolean;
  /** Variant for destructive actions (delete, remove) @default false */
  destructive?: boolean;
  /** Additional class name for the container */
  className?: string;
  /** Inline styles for the container */
  style?: CSSProperties;
  /** Additional props for the confirm button */
  confirmButtonProps?: Partial<DialogActionButtonProps>;
  /** Additional props for the cancel button */
  cancelButtonProps?: Partial<DialogActionButtonProps>;
}

interface ActionBtnConfig {
  baseClassName: string;
  defaultColor: DialogActionButtonColor;
  defaultVariant: DialogActionButtonVariant;
  onClick: () => void;
  disabled: boolean;
  autoFocus?: boolean;
  ariaBusy?: boolean;
  startIcon?: React.ReactNode;
  label: string;
  extraProps?: Partial<DialogActionButtonProps>;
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
  const {
    className: extraClassName,
    color = defaultColor,
    variant = defaultVariant,
    size = "medium",
    startIcon: _extraStartIcon,
    endIcon,
    type,
    href,
    disableElevation: _disableElevation,
    disableFocusRipple: _disableFocusRipple,
    disableRipple: _disableRipple,
    disableTouchRipple: _disableTouchRipple,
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
        style,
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
          style={style}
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
