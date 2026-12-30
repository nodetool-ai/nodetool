/**
 * ColorSwatch Component
 *
 * A clickable color swatch/indicator for color pickers and palettes.
 * Extracts repeated color-swatch patterns from SwatchPanel and similar components.
 */

import React from "react";
import { useTranslation } from "react-i18next";
import { Box as MuiBox, type BoxProps } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { Tooltip } from "./Tooltip.js";
import { MOTION, Z_INDEX, shadowColor, sxEntries } from "./tokens.js";
import {
  hasEmotionClassName,
  hasMuiSystemProps,
  joinClassNames
} from "./Box.js";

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

const ColorSwatchMuiFallback: React.FC<
  ColorSwatchProps & { ariaLabel: string; onActivate: () => void }
> = ({
  color,
  size = 24,
  selected = false,
  onClick,
  borderRadius,
  shape = "square",
  sx,
  ariaLabel,
  onActivate,
  showTooltip: _showTooltip,
  tooltip: _tooltip,
  ...props
}) => {
  const theme = useTheme();
  const radius =
    borderRadius ??
    (shape === "circle" ? theme.rounded.circle : theme.rounded.sm);

  return (
    <MuiBox
      onClick={onActivate}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? (e) => e.key === "Enter" && onActivate() : undefined}
      aria-label={ariaLabel}
      sx={[
        {
          width: size,
          height: size,
          minWidth: size,
          borderRadius: radius,
          backgroundColor: color,
          cursor: onClick ? "pointer" : "default",
          border: selected
            ? `2px solid ${theme.vars.palette.primary.main}`
            : `1px solid ${theme.vars.palette.grey[700]}`,
          boxShadow: selected
            ? `0 0 0 1px ${theme.vars.palette.background.default}`
            : undefined,
          transition: `${MOTION.transform}, ${MOTION.shadow}`,
          "&:hover": onClick
            ? {
                transform: "scale(1.1)",
                boxShadow: (t) => `0 2px 8px ${shadowColor(t, 0.3)}`,
                zIndex: Z_INDEX.raised
              }
            : undefined
        },
        ...sxEntries(sx)
      ]}
      {...props}
    />
  );
};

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
    sx,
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

    const needsMuiFallback =
      sx !== undefined ||
      hasEmotionClassName(className) ||
      hasMuiSystemProps(props as Record<string, unknown>);

    const swatch = needsMuiFallback ? (
      <ColorSwatchMuiFallback
        color={color}
        size={size}
        selected={selected}
        onClick={onClick}
        borderRadius={borderRadius}
        shape={shape}
        sx={sx}
        className={className}
        style={style}
        {...(component ? { component } : {})}
        ariaLabel={ariaLabel}
        onActivate={handleClick}
        {...props}
      />
    ) : (
      React.createElement(component ?? "div", {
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
      })
    );

    if (showTooltip || tooltip) {
      return <Tooltip title={tooltip || color}>{swatch}</Tooltip>;
    }

    return swatch;
  }
);

ColorSwatch.displayName = "ColorSwatch";
