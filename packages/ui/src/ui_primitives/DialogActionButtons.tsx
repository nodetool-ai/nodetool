/** @jsxImportSource @emotion/react */
/**
 * DialogActionButtons
 *
 * A standardized component for dialog confirm/cancel button pairs.
 * Provides consistent styling and behavior for dialog actions.
 *
 * @example
 * <DialogActionButtons
 *   onConfirm={handleSave}
 *   onCancel={handleClose}
 *   confirmText="Save"
 *   cancelText="Cancel"
 * />
 */

import { forwardRef, useCallback, memo } from "react";
import { useTranslation } from "react-i18next";
import { Button, ButtonProps } from "@mui/material";
import { ButtonSpinner } from "./ButtonSpinner.js";
import DialogActions from "@mui/material/DialogActions";
import { MOTION } from "./tokens.js";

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
      const resolvedConfirmText = confirmText ?? t("i18n-next103.dialogActionButtons.confirm");
      const resolvedCancelText = cancelText ?? t("i18n-next103.dialogActionButtons.cancel");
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

      return (
        <DialogActions
          ref={ref}
          className={`dialog-actions ${className ?? ""}`}
        >
          <Button
            className="button-cancel"
            onClick={handleCancel}
            disabled={cancelHeld}
            color="inherit"
            sx={{ transition: MOTION.all }}
            {...cancelButtonProps}
          >
            {resolvedCancelText}
          </Button>
          <Button
            className="button-confirm"
            onClick={handleConfirm}
            disabled={isLoading || confirmDisabled}
            color={destructive ? "error" : "primary"}
            variant="contained"
            autoFocus
            sx={{ transition: MOTION.all }}
            aria-busy={isLoading || undefined}
            {...confirmButtonProps}
            startIcon={
              isLoading ? (
                <ButtonSpinner size={confirmButtonProps?.size ?? "medium"} />
              ) : (
                confirmButtonProps?.startIcon
              )
            }
          >
            {resolvedConfirmText}
          </Button>
        </DialogActions>
      );
    }
  )
);

DialogActionButtons.displayName = "DialogActionButtons";
