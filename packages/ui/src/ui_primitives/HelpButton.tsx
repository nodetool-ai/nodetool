/**
 * HelpButton
 *
 * A standardized help icon button styled via `@layer nt.components`.
 */

import React, { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "./Tooltip.js";
import {
  HelpIcon,
  HelpOutlineIcon,
  LiveHelpIcon,
  QuestionMarkIcon
} from "../icons.js";
import { TOOLTIP_ENTER_DELAY } from "../tooltipDelays.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";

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

const getIcon = (variant: HelpIconVariant, fontSize: "small" | "medium" | "inherit") => {
  const size = fontSize === "medium" ? "md" : "sm";
  switch (variant) {
    case "helpOutline":
      return <HelpOutlineIcon size={size} />;
    case "question":
      return <QuestionMarkIcon size={size} />;
    case "liveHelp":
      return <LiveHelpIcon size={size} />;
    case "help":
    default:
      return <HelpIcon size={size} />;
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
    <button
      type="button"
      className={cn(
        "nt-action-icon-btn",
        `nt-action-icon-btn--size-${size}`,
        active && "nt-action-icon-btn--active",
        "help-button",
        editorClassNames.nodrag,
        active && "active",
        className
      )}
      onClick={handleClick}
      disabled={disabled}
      aria-label={tooltipText}
      tabIndex={disabled ? -1 : tabIndex}
    >
      {getIcon(iconVariant, iconSize)}
    </button>
  );

  if (tooltipText) {
    return (
      <Tooltip title={tooltipText} enterDelay={TOOLTIP_ENTER_DELAY} placement={tooltipPlacement}>
        <span className="nt-action-icon-btn-wrap">{button}</span>
      </Tooltip>
    );
  }

  return button;
});

HelpButton.displayName = "HelpButton";

export default HelpButton;
