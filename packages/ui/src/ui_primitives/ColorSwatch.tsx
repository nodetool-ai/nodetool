/**
 * ColorSwatch Component
 *
 * A clickable color swatch/indicator for color pickers and palettes.
 * Extracts repeated color-swatch patterns from SwatchPanel and similar components.
 */

import React from "react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "./Tooltip.js";
import { type BoxProps, joinClassNames } from "./Box.js";

export interface ColorSwatchProps extends Omit<BoxProps, "color" | "onClick"> {
  /** Color value (any valid CSS color) */
  color: string;
  /** Swatch size in pixels */
  size?: number;
  /** Whether the swatch is selected */
  selected?: boolean;
  /** Click handler */
  onClick?: (color: string) => void;
  /** Show color value as tooltip */
  showTooltip?: boolean;
  /** Custom tooltip text */
  tooltip?: string;
  /** Border radius in pixels */
  borderRadius?: number;
  /** Shape variant */
  shape?: "square" | "circle";
}

/**
 * ColorSwatch - A clickable color indicator
 */
export const ColorSwatch: React.FC<ColorSwatchProps> = React.memo(
  ({
    color,
    size = 24,
    selected = false,
    onClick,
    showTooltip = false,
    tooltip,
    borderRadius,
    shape = "square",
    className,
    style,
    component,
    ...props
  }) => {
    const { t } = useTranslation();
    const ariaLabel = t("i18n-next92.colorSwatch.ariaLabel", { color });

    const handleClick = () => {
      onClick?.(color);
    };

    const swatch = React.createElement(component ?? "div", {
      onClick: handleClick,
      role: onClick ? "button" : undefined,
      tabIndex: onClick ? 0 : undefined,
      onKeyDown: onClick
        ? (e: React.KeyboardEvent) => {
            if (e.key === "Enter") {
              handleClick();
            }
          }
        : undefined,
      "aria-label": ariaLabel,
      className: joinClassNames(
        "nt-color-swatch",
        shape === "circle" && "nt-color-swatch--circle",
        selected && "nt-color-swatch--selected",
        Boolean(onClick) && "nt-color-swatch--clickable",
        className
      ),
      style: {
        width: size,
        height: size,
        minWidth: size,
        backgroundColor: color,
        ...(borderRadius !== undefined ? { borderRadius } : undefined),
        ...style
      },
      ...props
    });

    if (showTooltip || tooltip) {
      return <Tooltip title={tooltip || color}>{swatch}</Tooltip>;
    }

    return swatch;
  }
);

ColorSwatch.displayName = "ColorSwatch";
