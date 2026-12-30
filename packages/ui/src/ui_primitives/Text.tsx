/**
 * Text Component
 *
 * A flexible text component with size, color, and weight variants.
 * Simplifies common typography patterns across the application.
 */

import React, { forwardRef } from "react";
import { Typography, type TypographyProps } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import {
  type CssVarStyle,
  hasEmotionClassName,
  hasMuiSystemProps,
  isDottedPaletteColor,
  joinClassNames
} from "./Box.js";

export interface TextProps extends Omit<TypographyProps, "variant"> {
  /** Text size variant — five sizes (22/18/15/13/11px), no aliases */
  size?: "giant" | "big" | "normal" | "small" | "smaller";
  /** Text color variant */
  color?: "primary" | "secondary" | "error" | "warning" | "success" | "inherit" | string;
  /**
   * Font weight. Defaults to the sanctioned weight for the chosen size
   * (the size+weight combo from the design system). Only override with an
   * allowed weight (400/500/600) when the role's default genuinely doesn't fit.
   */
  weight?: 400 | 500 | 600 | "normal";
  /** Font family */
  family?: "primary" | "secondary";
  /** Truncate text with ellipsis */
  truncate?: boolean;
  /** Line clamp (multiline truncation) */
  lineClamp?: number;
  /** Polymorphic component type (e.g., "a" for anchor) */
  component?: React.ElementType;
  /** URL for anchor usage */
  href?: string;
  /** Link target */
  target?: string;
  /** Link rel attribute */
  rel?: string;
  /** Button type, for `component="button"` usage */
  type?: "button" | "submit" | "reset";
}

// Font sizes are driven by the theme CSS variables (single source of truth
// in ThemeNodetool). Five names, five real values — no aliases.
const FONT_SIZES = {
  giant: "var(--fontSizeGiant)",
  big: "var(--fontSizeBig)",
  normal: "var(--fontSizeNormal)",
  small: "var(--fontSizeSmall)",
  smaller: "var(--fontSizeSmaller)"
} satisfies Record<NonNullable<TextProps["size"]>, string>;

// The sanctioned size+weight combos for the sans family: 22/18→600
// (display/title), 15→400 (body), 13→500 (label), 11→400 (caption). The mono
// family is 400 throughout.
const SANS_WEIGHTS = {
  giant: 600,
  big: 600,
  normal: 400,
  small: 500,
  smaller: 400
} satisfies Record<NonNullable<TextProps["size"]>, 400 | 500 | 600>;

const SIZE_CLASS: Readonly<Record<NonNullable<TextProps["size"]>, string | undefined>> = {
  giant: "nt-text--giant",
  big: "nt-text--big",
  normal: undefined,
  small: "nt-text--small",
  smaller: "nt-text--smaller"
};

const SEMANTIC_COLOR_CLASS: Readonly<Record<string, string | undefined>> = {
  inherit: undefined,
  primary: "nt-text--color-primary",
  secondary: "nt-text--color-secondary",
  error: "nt-text--color-error",
  warning: "nt-text--color-warning",
  success: "nt-text--color-success"
};

const ALIGN_CLASS: Readonly<Record<string, string | undefined>> = {
  inherit: undefined,
  left: "nt-text--align-left",
  center: "nt-text--align-center",
  right: "nt-text--align-right",
  justify: "nt-text--align-justify"
};

const TRUNCATE_STYLES: React.CSSProperties = {
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap"
};

const resolveColor = (color: string, theme: Theme): string => {
  switch (color) {
    case "inherit":
      return "inherit";
    case "primary":
      return theme.vars.palette.primary.main;
    case "secondary":
      return theme.vars.palette.text.secondary;
    case "error":
      return theme.vars.palette.error.main;
    case "warning":
      return theme.vars.palette.warning.main;
    case "success":
      return theme.vars.palette.success.main;
    default:
      return color;
  }
};

const TextMuiFallback = forwardRef<HTMLElement, TextProps>(
  (
    {
      size = "normal",
      color = "inherit",
      weight,
      family = "primary",
      truncate = false,
      lineClamp,
      sx,
      children,
      ...props
    },
    ref
  ) => {
    const theme = useTheme();

    const defaultWeight = family === "secondary" ? 400 : SANS_WEIGHTS[size];
    const resolvedWeight = weight === "normal" ? 400 : weight ?? defaultWeight;

    const truncateStyles = lineClamp
      ? {
          display: "-webkit-box",
          WebkitLineClamp: lineClamp,
          WebkitBoxOrient: "vertical" as const,
          overflow: "hidden",
          textOverflow: "ellipsis"
        }
      : truncate
        ? TRUNCATE_STYLES
        : undefined;

    return (
      <Typography
        ref={ref}
        sx={[
          {
            fontSize: FONT_SIZES[size],
            color: resolveColor(color, theme),
            fontWeight: resolvedWeight,
            fontFamily: family === "secondary" ? theme.fontFamily2 : theme.fontFamily1,
            ...truncateStyles
          },
          ...(Array.isArray(sx) ? sx : [sx])
        ]}
        {...props}
      >
        {children}
      </Typography>
    );
  }
);

TextMuiFallback.displayName = "TextMuiFallback";

/**
 * Text - A flexible text component with theme-aware styling
 */
export const Text = forwardRef<HTMLElement, TextProps>((allProps, ref) => {
  const {
    size = "normal",
    color = "inherit",
    weight,
    family = "primary",
    truncate = false,
    lineClamp,
    align = "inherit",
    noWrap = false,
    gutterBottom = false,
    paragraph = false,
    classes,
    variantMapping,
    component,
    className,
    style,
    sx,
    children,
    ...rest
  } = allProps;

  if (
    sx !== undefined ||
    classes !== undefined ||
    variantMapping !== undefined ||
    hasEmotionClassName(className) ||
    isDottedPaletteColor(color) ||
    hasMuiSystemProps(rest as Record<string, unknown>)
  ) {
    return <TextMuiFallback ref={ref} {...allProps} />;
  }

  const defaultWeight = family === "secondary" ? 400 : SANS_WEIGHTS[size];
  const resolvedWeight = weight === "normal" ? 400 : weight ?? defaultWeight;
  const weightClass =
    resolvedWeight === 500
      ? "nt-text--weight-500"
      : resolvedWeight === 600
        ? "nt-text--weight-600"
        : undefined;

  const isKnownColor = Object.prototype.hasOwnProperty.call(SEMANTIC_COLOR_CLASS, color);
  const colorClass = isKnownColor ? SEMANTIC_COLOR_CLASS[color] : "nt-text--color-custom";
  const customColor = isKnownColor ? undefined : color;

  let mergedStyle: CssVarStyle | undefined = style as CssVarStyle | undefined;
  if (customColor !== undefined || lineClamp) {
    mergedStyle = {
      ...(customColor !== undefined ? { "--nt-text-color": customColor } : undefined),
      ...(lineClamp ? { "--nt-text-line-clamp": String(lineClamp) } : undefined),
      ...style
    };
  }

  return React.createElement(
    component ?? "p",
    {
      ref,
      className: joinClassNames(
        "nt-text",
        SIZE_CLASS[size],
        family === "secondary" && "nt-text--mono",
        weightClass,
        colorClass,
        lineClamp ? "nt-text--line-clamp" : (truncate || noWrap) && "nt-text--truncate",
        gutterBottom && "nt-text--gutter-bottom",
        paragraph && "nt-text--paragraph",
        ALIGN_CLASS[align],
        className
      ),
      style: mergedStyle,
      ...rest
    },
    children
  );
});

Text.displayName = "Text";
