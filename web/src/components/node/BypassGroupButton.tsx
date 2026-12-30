/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { Tooltip, ToolbarIconButton, MOTION, BORDER_RADIUS, getSpacingPx, SPACING } from "../ui_primitives";
import { PowerSettingsNewIcon } from "@nodetool-ai/ui/icons";
import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";

const styles = (theme: Theme, isBypassed: boolean) =>
  css({
    "&.bypass-button": {
      width: 28,
      height: 28,
      padding: 0,
      borderRadius: BORDER_RADIUS.circle,
      backgroundColor: isBypassed
        ? theme.vars.palette.warning.dark
        : "transparent",
      border: `1px solid ${isBypassed ? theme.vars.palette.warning.main : theme.vars.palette.grey[600]}`,
      color: isBypassed
        ? theme.vars.palette.warning.contrastText
        : theme.vars.palette.grey[400],
      transition: `all ${MOTION.fast}`,
      "&:hover": {
        backgroundColor: isBypassed
          ? theme.vars.palette.warning.main
          : theme.vars.palette.grey[800],
        color: theme.vars.palette.grey[100],
        borderColor: isBypassed
          ? theme.vars.palette.warning.light
          : theme.vars.palette.grey[500]
      },
      "& svg": {
        fontSize: 20,
        "--nt-icon-size": "20px"
      }
    }
  });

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

  const buttonStyles = useMemo(
    () => styles(theme, isBypassed),
    [theme, isBypassed]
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
        css={buttonStyles}
        className="bypass-button"
        onClick={onClick}
      >
        <PowerSettingsNewIcon />

      </ToolbarIconButton>
    </Tooltip>
  );
});

BypassGroupButton.displayName = "BypassGroupButton";

export default BypassGroupButton;
