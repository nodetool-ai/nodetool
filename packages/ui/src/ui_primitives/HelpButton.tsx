/** @jsxImportSource @emotion/react */
import React, { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { IconButton } from "@mui/material";
import { Tooltip } from "./Tooltip.js";
import HelpIcon from "@mui/icons-material/Help";
import HelpOutlineIcon from "@mui/icons-material/HelpOutline";
import QuestionMarkIcon from "@mui/icons-material/QuestionMark";
import LiveHelpIcon from "@mui/icons-material/LiveHelp";
import { TOOLTIP_ENTER_DELAY } from "../tooltipDelays.js";
import { MOTION } from "./tokens.js";
import { iconButtonBoxSx } from "./ToolbarIconButton.js";

export type HelpIconVariant = "help" | "helpOutline" | "question" | "liveHelp";

export interface HelpButtonProps {
  /** Click handler */
  onClick: () => void;
  /** Icon variant */
  iconVariant?: HelpIconVariant;
  /** Button size */
  size?: "small" | "medium" | "large";
  /** Tooltip text */
  tooltip?: string;
  /** Whether the help mode is active */
  active?: boolean;
  /** Whether the button is disabled */
  disabled?: boolean;
  /** Tooltip placement */
  tooltipPlacement?: "top" | "bottom" | "left" | "right";
  /** Additional className */
  className?: string;
  /** Tab index for keyboard navigation */
  tabIndex?: number;
}

const styles = (theme: Theme) => css`
  .help-button {
    color: ${theme.vars.palette.text.secondary};
    transition: ${MOTION.all};
    
    &:hover {
      color: ${theme.vars.palette.text.primary};
      background-color: ${theme.vars.palette.action.hover};
    }
    
    &.active {
      color: ${theme.vars.palette.primary.main};
      background-color: ${theme.vars.palette.action.selected};
    }
    
    &.Mui-disabled {
      color: ${theme.vars.palette.action.disabled};
    }
  }
`;

const getIcon = (variant: HelpIconVariant, fontSize: "small" | "medium" | "inherit") => {
  const size = fontSize === "medium" ? "medium" : "small";
  switch (variant) {
    case "helpOutline":
      return <HelpOutlineIcon fontSize={size} />;
    case "question":
      return <QuestionMarkIcon fontSize={size} />;
    case "liveHelp":
      return <LiveHelpIcon fontSize={size} />;
    case "help":
    default:
      return <HelpIcon fontSize={size} />;
  }
};

export const HelpButton: React.FC<HelpButtonProps> = memo(({
  onClick,
  iconVariant = "helpOutline",
  size = "small",
  tooltip,
  active = false,
  disabled = false,
  tooltipPlacement = "top",
  className,
  tabIndex = 0
}) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const tooltipText = tooltip ?? t("i18n-next85.uiPrimitives.help");
  const iconSize = size === "large" ? "medium" : "small";

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      onClick();
    },
    [onClick]
  );
  
  const button = (
    <IconButton
      className={`help-button nodrag ${active ? "active" : ""} ${className || ""}`}
      size={size}
      onClick={handleClick}
      disabled={disabled}
      aria-label={tooltipText}
      tabIndex={tabIndex}
      sx={iconButtonBoxSx(size)}
    >
      {getIcon(iconVariant, iconSize)}
    </IconButton>
  );
  
  if (tooltipText) {
    return (
      <span css={styles(theme)}>
        <Tooltip title={tooltipText} enterDelay={TOOLTIP_ENTER_DELAY} placement={tooltipPlacement}>
          <span>{button}</span>
        </Tooltip>
      </span>
    );
  }

  return <span css={styles(theme)}>{button}</span>;
});

HelpButton.displayName = "HelpButton";

export default HelpButton;
