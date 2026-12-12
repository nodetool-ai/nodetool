import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import ViewQuiltOutlinedIcon from "@mui/icons-material/ViewQuiltOutlined";

import { useNotificationStore } from "../../stores/NotificationStore";
import { EditorButton } from "../ui_primitives";
import { setSimpleMode } from "../../hooks/useSimpleMode";

/**
 * Simple mode's way out on Home: turns the setting off, so Home, the rail and
 * + New show everything again. The note says where to turn it back on.
 */
const LeaveSimpleModeButton = () => {
  const { t } = useTranslation();
  const addNotification = useNotificationStore((state) => state.addNotification);
  const handleClick = useCallback(() => {
    setSimpleMode(false);
    addNotification({
      type: "info",
      alert: true,
      content: t("simple_entry.leave.notice")
    });
  }, [addNotification, t]);

  return (
    <EditorButton
      className="leave-simple-mode"
      variant="text"
      density="compact"
      startIcon={<ViewQuiltOutlinedIcon />}
      onClick={handleClick}
    >
      {t("simple_entry.leave.label")}
    </EditorButton>
  );
};

export default LeaveSimpleModeButton;
