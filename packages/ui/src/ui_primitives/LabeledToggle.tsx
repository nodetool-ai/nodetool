/**
 * LabeledToggle
 *
 * A toggle button with an icon, label, and expand/collapse indicator.
 * Combines IconButton with visual label and rotatable expand icon.
 * Commonly used for collapsible sections, mode toggles, and feature toggles.
 */

import React, { useCallback, useMemo, memo } from "react";
import { useTranslation } from "react-i18next";
import { Box as MuiBox } from "@mui/material";
import { useTheme, type SxProps, type Theme } from "@mui/material/styles";
import type { TooltipProps } from "@mui/material/Tooltip";
import { ExpandMoreIcon } from "../icons.js";
import { Tooltip } from "./Tooltip.js";
import {
  TOOLTIP_ENTER_DELAY,
  TOOLTIP_ENTER_NEXT_DELAY
} from "../tooltipDelays.js";
import { editorClassNames } from "../editor_ui/editorUtils.js";
import { hasEmotionClassName, joinClassNames } from "./Box.js";
import { MOTION, BORDER_RADIUS, sxEntries } from "./tokens.js";
import { focusRing } from "./selectionStyles.js";
import { activateOnKey } from "./keyboardActivation.js";
import { Text } from "./Text.js";

export interface LabeledToggleProps {
  /**
   * Whether the toggle is in the open/active state
   */
  isOpen: boolean;
  /**
   * Toggle handler
   */
  onToggle: (event?: React.MouseEvent) => void;
  /**
   * Label to show when closed (falls back to 'label' if not provided)
   */
  showLabel?: string;
  /**
   * Label to show when open (falls back to 'label' if not provided)
   */
  hideLabel?: string;
  /**
   * Generic label (used when showLabel/hideLabel not provided)
   */
  label?: string;
  /**
   * Icon to display alongside the toggle
   */
  icon?: React.ReactNode;
  /**
   * Whether to show the expand/collapse indicator
   * @default true
   */
  showExpandIcon?: boolean;
  /**
   * Custom expand icon (defaults to ExpandMoreIcon)
   */
  expandIcon?: React.ReactNode;
  /**
   * Whether the toggle is disabled
   * @default false
   */
  disabled?: boolean;
  /**
   * Tooltip placement
   * @default "bottom-start"
   */
  tooltipPlacement?: TooltipProps["placement"];
  /**
   * Tooltip enter delay
   * @default TOOLTIP_ENTER_DELAY
   */
  enterDelay?: number;
  /**
   * Additional class name
   */
  className?: string;
  /**
   * Additional sx styles for the container
   */
  sx?: SxProps<Theme>;
  /**
   * Whether to show tooltip
   * @default true
   */
  showTooltip?: boolean;
  /**
   * @deprecated The expand indicator is no longer a separate button; the
   * whole toggle is one button. Kept so existing callers still compile.
   */
  size?: "small" | "medium" | "large";
  /**
   * Whether to add nodrag class for ReactFlow compatibility
   * @default true
   */
  nodrag?: boolean;
}

const LabeledToggleMuiFallback: React.FC<{
  isOpen: boolean;
  disabled: boolean;
  showExpandIcon: boolean;
  className?: string;
  nodrag: boolean;
  sx?: SxProps<Theme>;
  onClick?: (event: React.MouseEvent) => void;
  onKeyDown?: React.KeyboardEventHandler;
  children: React.ReactNode;
}> = ({
  isOpen,
  disabled,
  showExpandIcon,
  className,
  nodrag,
  sx,
  onClick,
  onKeyDown,
  children
}) => {
  const theme = useTheme();
  return (
    <MuiBox
      className={joinClassNames(
        "labeled-toggle",
        isOpen && "open",
        disabled && "disabled",
        nodrag && editorClassNames.nodrag,
        className
      )}
      sx={[
        {
          display: "flex",
          alignItems: "center",
          width: "fit-content",
          gap: 1,
          px: 0,
          py: 0.5,
          lineHeight: 1.35,
          color: isOpen
            ? theme.vars.palette.text.primary
            : theme.vars.palette.text.secondary,
          cursor: disabled ? "default" : "pointer",
          userSelect: "none",
          opacity: disabled ? 0.5 : 1,
          transition: MOTION.opacity,
          borderRadius: BORDER_RADIUS.sm,
          "&:focus-visible": focusRing(theme, 2)
        },
        ...sxEntries(sx)
      ]}
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled || undefined}
      aria-expanded={showExpandIcon ? isOpen : undefined}
      aria-pressed={showExpandIcon ? undefined : isOpen}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      {children}
    </MuiBox>
  );
};

const LabeledToggleInternal: React.FC<LabeledToggleProps> = ({
  isOpen,
  onToggle,
  showLabel,
  hideLabel,
  label,
  icon,
  showExpandIcon = true,
  expandIcon,
  disabled = false,
  tooltipPlacement = "bottom-start",
  enterDelay = TOOLTIP_ENTER_DELAY,
  className,
  sx,
  showTooltip = true,
  nodrag = true
}) => {
  const { t } = useTranslation();

  const labelText = isOpen
    ? hideLabel ?? label ?? t("i18n-next96.uiPrimitives.labeledToggle.hide")
    : showLabel ?? label ?? t("i18n-next96.uiPrimitives.labeledToggle.show");

  const handleToggle = useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation();
      onToggle(event);
    },
    [onToggle]
  );

  // The toggle is a single button: Enter and Space activate it like a native
  // one, so keyboard users can open and close it too.
  const handleKeyDown = useMemo(
    () =>
      activateOnKey((event) => {
        event.stopPropagation();
        onToggle();
      }),
    [onToggle]
  );

  // A visual indicator only: the whole toggle is the button, so a nested
  // button here would be a second, redundant tab stop.
  const inner = (
    <>
      {showExpandIcon && (
        <span
          aria-hidden
          className={joinClassNames(
            "nt-labeled-toggle__expand",
            isOpen && "nt-labeled-toggle__expand--open",
            "labeled-toggle-expand"
          )}
        >
          {expandIcon || <ExpandMoreIcon size="inherit" />}
        </span>
      )}
      {icon && <span className="nt-labeled-toggle__icon">{icon}</span>}
      <Text
        component="span"
        size="small"
        className="nt-labeled-toggle__label labeled-toggle-label"
      >
        {labelText}
      </Text>
    </>
  );

  const needsMuiFallback = sx !== undefined || hasEmotionClassName(className);

  const content = needsMuiFallback ? (
    <LabeledToggleMuiFallback
      isOpen={isOpen}
      disabled={disabled}
      showExpandIcon={showExpandIcon}
      className={className}
      nodrag={nodrag}
      sx={sx}
      onClick={disabled ? undefined : handleToggle}
      onKeyDown={disabled ? undefined : handleKeyDown}
    >
      {inner}
    </LabeledToggleMuiFallback>
  ) : (
    <div
      className={joinClassNames(
        "nt-labeled-toggle",
        isOpen && "nt-labeled-toggle--open",
        disabled && "nt-labeled-toggle--disabled",
        "labeled-toggle",
        isOpen && "open",
        disabled && "disabled",
        nodrag && editorClassNames.nodrag,
        className
      )}
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled || undefined}
      aria-expanded={showExpandIcon ? isOpen : undefined}
      aria-pressed={showExpandIcon ? undefined : isOpen}
      onClick={disabled ? undefined : handleToggle}
      onKeyDown={disabled ? undefined : handleKeyDown}
    >
      {inner}
    </div>
  );

  if (showTooltip && labelText) {
    return (
      <Tooltip
        title={labelText}
        enterDelay={enterDelay}
        enterNextDelay={TOOLTIP_ENTER_NEXT_DELAY}
        placement={tooltipPlacement}
      >
        {content}
      </Tooltip>
    );
  }

  return content;
};

export const LabeledToggle = memo(LabeledToggleInternal);

LabeledToggle.displayName = "LabeledToggle";

export default LabeledToggle;
