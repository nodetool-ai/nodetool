import { memo } from "react";
import { ConfirmDialog as Dialog, type ConfirmDialogProps } from "@nodetool-ai/ui-mui-compat";
import { useNotificationStore } from "../../stores/NotificationStore";

export type { ConfirmDialogProps };

export const ConfirmDialog = memo(function ConfirmDialog(props: ConfirmDialogProps) {
  const notify = useNotificationStore((state) => state.addNotification);
  return <Dialog notify={notify} {...props} />;
});

export default ConfirmDialog;
