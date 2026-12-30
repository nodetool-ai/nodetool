/** @jsxImportSource @emotion/react */
/**
 * ConfirmDialog
 *
 * Confirmation dialog built on the `Dialog` primitive. Runs `onConfirm`,
 * closes, and optionally posts a notification.
 */

import React, { useCallback, memo } from "react";
import { Dialog } from "./Dialog.js";

export interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  content?: React.ReactNode;
  confirmText: string;
  cancelText: string;
  notify?: (message: { content: string; type: "success" | "error" | "info"; alert?: boolean }) => void;
  notificationMessage?: string;
  notificationType?: "success" | "error" | "info";
  alert?: boolean;
  /** Renders the confirm button in the error color, for delete and remove. */
  destructive?: boolean;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = memo(
  function ConfirmDialog({
    open,
    onClose,
    onConfirm,
    title,
    content,
    confirmText,
    cancelText,
    notify,
    notificationMessage,
    notificationType = "info",
    alert,
    destructive
  }) {
    const handleConfirm = useCallback(() => {
      onConfirm();
      onClose();
      if (notificationMessage) {
        notify?.({
          content: notificationMessage,
          type: notificationType,
          alert: alert
        });
      }
    }, [
      onConfirm,
      onClose,
      notificationMessage,
      notify,
      notificationType,
      alert
    ]);

    return (
      <Dialog
        open={open}
        onClose={onClose}
        title={title}
        content={content}
        onConfirm={handleConfirm}
        onCancel={onClose}
        confirmText={confirmText}
        cancelText={cancelText}
        destructive={destructive}
      />
    );
  }
);

ConfirmDialog.displayName = "ConfirmDialog";

export default ConfirmDialog;
