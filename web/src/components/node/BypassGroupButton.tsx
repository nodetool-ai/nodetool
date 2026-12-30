import { Tooltip, ToolbarIconButton } from "../ui_primitives";
import { PowerSettingsNewIcon } from "@nodetool-ai/ui/icons";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import "./BypassGroupButton.css";

interface BypassGroupButtonProps {
  isBypassed: boolean;
  onClick: () => void;
}

const BypassGroupButton: React.FC<BypassGroupButtonProps> = memo(({
  isBypassed,
  onClick
}) => {
  const { t } = useTranslation();

  return (
    <Tooltip
      title={
        <div className="tooltip-span nt-web-bypass-group-button-02e6e5-tooltip">
          <span className="nt-web-bypass-group-button-02e6e5-tooltip-title">
            {isBypassed
              ? t("i18n-next36.nodeEditor.bypass.enableAllNodes")
              : t("i18n-next36.nodeEditor.bypass.disableAllNodes")}
          </span>
          <span className="nt-web-bypass-group-button-02e6e5-tooltip-shortcut">
            <kbd>B</kbd>
          </span>
        </div>
      }
    >
      <ToolbarIconButton
        title={isBypassed
          ? t("i18n-next36.nodeEditor.bypass.enableAllNodes")
          : t("i18n-next36.nodeEditor.bypass.disableAllNodes")}
        aria-label={isBypassed
          ? t("i18n-next36.nodeEditor.bypass.enableAllNodes")
          : t("i18n-next36.nodeEditor.bypass.disableAllNodes")}
        size="small"
        tabIndex={-1}
       
        className={["bypass-button", "nt-web-bypass-group-button-02e6e5-styles", (isBypassed && "nt-web-bypass-group-button-02e6e5-styles--is-bypassed")].filter(Boolean).join(" ")}
        onClick={onClick}
      >
        <PowerSettingsNewIcon />

      </ToolbarIconButton>
    </Tooltip>
  );
});

BypassGroupButton.displayName = "BypassGroupButton";

export default BypassGroupButton;
