/**
 * The assistant panel toggle of a document bar. Every editor uses this one
 * name and icon, whatever its assistant is built on.
 */
import { useTranslation } from "react-i18next";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";

import { CountBadge } from "./CountBadge.js";
import { ToolbarIconButton } from "./ToolbarIconButton.js";

export interface AssistantToggleProps {
  open: boolean;
  onToggle: () => void;
  size?: "small" | "medium";
  /** Conversations behind the assistant, shown as a badge when above 0. */
  count?: number;
  "data-testid"?: string;
}

export const AssistantToggle = ({
  open,
  onToggle,
  size,
  count,
  "data-testid": testId
}: AssistantToggleProps) => {
  const { t } = useTranslation();
  return (
    <ToolbarIconButton
      icon={
        count ? (
          <CountBadge count={count} size="small" color="primary">
            <AutoAwesomeIcon />
          </CountBadge>
        ) : (
          <AutoAwesomeIcon />
        )
      }
      tooltip={
        open
          ? t("i18n-next103.documentBar.hideAssistant")
          : t("i18n-next103.documentBar.showAssistant")
      }
      ariaLabel={t("i18n-next103.documentBar.assistant")}
      active={open}
      aria-pressed={open}
      onClick={onToggle}
      size={size}
      data-testid={testId}
    />
  );
};
