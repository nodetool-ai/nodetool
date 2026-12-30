/**
 * ShortcutHint
 *
 * A small badge component that displays keyboard shortcut hints.
 * Shows keyboard combinations in a compact, visually consistent format.
 *
 * @example
 * <ShortcutHint shortcut={["Ctrl", "S"]} />
 * <ShortcutHint shortcut={["⌘", "Enter"]} />
 */

import React, { memo } from "react";
import { Box as MuiBox, type BoxProps } from "@mui/material";
import { hasEmotionClassName, hasMuiSystemProps, joinClassNames } from "./Box.js";
import { BORDER_RADIUS, MOTION } from "./tokens.js";
import { SPACING, getSpacingPx } from "./spacing.js";

export interface ShortcutHintProps extends BoxProps {
  /**
   * The keyboard shortcut to display.
   * Array of key names, e.g., ["Ctrl", "S"] or ["⌘", "Enter"]
   */
  shortcut: string[];
  /**
   * Size variant for the hint
   * @default "small"
   */
  size?: "small" | "medium";
}

const symbolMap: Record<string, string> = {
  ctrl: "Ctrl",
  control: "Ctrl",
  meta: "⌘",
  cmd: "⌘",
  command: "⌘",
  alt: "Alt",
  option: "⌥",
  opt: "⌥",
  shift: "⇧",
  enter: "↵",
  return: "↵",
  escape: "⎋",
  esc: "⎋",
  backspace: "⌫",
  delete: "⌦",
  del: "⌦",
  tab: "⇥",
  space: "␣",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→"
};

/**
 * Convert common key names to their display symbols
 */
const formatKey = (key: string): string => {
  const normalized = key.toLowerCase();
  return symbolMap[normalized] || key.charAt(0).toUpperCase() + key.slice(1);
};

/**
 * A compact keyboard shortcut badge component.
 */
export const ShortcutHint: React.FC<ShortcutHintProps> = memo(
  ({ shortcut, size = "small", className, sx, component, ...rest }) => {
    const elements: React.ReactNode[] = [];

    shortcut.forEach((key, index) => {
      const formattedKey = formatKey(key);

      if (index > 0) {
        elements.push(
          <span
            key={`plus-${key}-${index}`}
            className="nt-shortcut-hint__plus"
            aria-hidden="true"
          >
            +
          </span>
        );
      }

      elements.push(
        <kbd key={`key-${key}-${index}`} className="nt-shortcut-hint__key">
          {formattedKey}
        </kbd>
      );
    });

    if (
      sx !== undefined ||
      hasEmotionClassName(className) ||
      hasMuiSystemProps(rest as Record<string, unknown>)
    ) {
      return (
        <MuiBox
          component={component ?? "span"}
          className={joinClassNames("shortcut-hint", className)}
          sx={[
            {
              display: "inline-flex",
              alignItems: "center",
              gap: size === "small" ? SPACING.micro : SPACING.xs,
              padding:
                size === "small"
                  ? `${getSpacingPx(SPACING.micro)} ${getSpacingPx(SPACING.xs)}`
                  : `${getSpacingPx(SPACING.xs)} ${getSpacingPx(SPACING.sm)}`,
              borderRadius: BORDER_RADIUS.sm,
              fontSize: "var(--fontSizeSmaller)",
              fontWeight: 500,
              letterSpacing: "0.5px",
              transition: MOTION.all,
              opacity: 0.8,
              "&:hover": {
                opacity: 1,
                backgroundColor: "action.selected"
              }
            },
            ...(Array.isArray(sx) ? sx : sx ? [sx] : [])
          ]}
          {...rest}
        >
          {elements}
        </MuiBox>
      );
    }

    return React.createElement(
      component ?? "span",
      {
        className: joinClassNames(
          "nt-shortcut-hint",
          size === "medium" && "nt-shortcut-hint--medium",
          "shortcut-hint",
          className
        ),
        ...rest
      },
      elements
    );
  }
);

ShortcutHint.displayName = "ShortcutHint";

export default ShortcutHint;
