import { useTheme } from "@mui/material/styles";
import { Tooltip, ToolbarIconButton, getSpacingPx, SPACING } from "../ui_primitives";
import { PowerSettingsNewIcon } from "@nodetool-ai/ui/icons";
import { memo, useMemo } from "react";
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
  const theme = useTheme();
  const { t } = useTranslation();

  const tooltipContainerStyles = useMemo(
    () => ({
      display: "flex" as const,
      flexDirection: "column" as const,
      alignItems: "center" as const,
      gap: getSpacingPx(SPACING.micro),
    }),
    []
  );

  const titleTextStyles = useMemo(
    () => ({
      fontSize: "1.1em",
      color: "white",
    }),
    []
  );

  const shortcutStyles = useMemo(
    () => ({
      fontSize: ".85em",
      color: theme.vars.palette.text.secondary,
    }),
    []
  );

  return (
    <Tooltip
      title={
        <div
          className="tooltip-span"
          style={tooltipContainerStyles}
        >
          <span style={titleTextStyles}>
            {isBypassed
              ? t("i18n-next36.nodeEditor.bypass.enableAllNodes")
              : t("i18n-next36.nodeEditor.bypass.disableAllNodes")}
          </span>
          <span style={shortcutStyles}>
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
