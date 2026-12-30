/**
 * Caption Component
 *
 * A small secondary text component for captions, hints, and helper text.
 * Provides consistent styling for supplementary text content.
 */

import React, { memo, forwardRef } from "react";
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

export interface CaptionProps extends Omit<TypographyProps, "variant"> {
  /** Caption size variant */
  size?: "small" | "smaller";
  /** Text color variant */
  color?: "primary" | "secondary" | "error" | "warning" | "success" | "muted" | string;
  /** Italic text */
  italic?: boolean;
  /** Polymorphic component type (e.g., "a" for anchor) */
  component?: React.ElementType;
  /** URL for anchor usage */
  href?: string;
  /** Link target */
  target?: string;
  /** Link rel attribute */
  rel?: string;
}

const FONT_SIZES = {
  small: "var(--fontSizeSmall)", // 13px — label combo
  smaller: "var(--fontSizeSmaller)" // 11px — caption combo
} satisfies Record<NonNullable<CaptionProps["size"]>, string>;

const SEMANTIC_COLOR_CLASS: Readonly<Record<string, string | undefined>> = {
  secondary: undefined,
  primary: "nt-text--color-primary",
  error: "nt-text--color-error",
  warning: "nt-text--color-warning",
  success: "nt-text--color-success",
  muted: "nt-text--color-muted",
  inherit: "nt-text--color-inherit"
};

const ALIGN_CLASS: Readonly<Record<string, string | undefined>> = {
  inherit: undefined,
  left: "nt-text--align-left",
  center: "nt-text--align-center",
  right: "nt-text--align-right",
  justify: "nt-text--align-justify"
};

const resolveColor = (color: string, theme: Theme): string => {
  switch (color) {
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
    case "muted":
      return theme.vars.palette.text.disabled;
    default:
      return color;
  }
};

const CaptionMuiFallback = forwardRef<HTMLElement, CaptionProps>(
  ({ size = "smaller", color = "secondary", italic = false, sx, children, ...props }, ref) => {
    const theme = useTheme();
    // Stay on the sanctioned combos: 13px text is medium (label), 11px is regular.
    const fontWeight = size === "small" ? 500 : 400;

    return (
      <Typography
        ref={ref}
        sx={[
          {
            fontSize: FONT_SIZES[size],
            fontWeight,
            color: resolveColor(color, theme),
            fontStyle: italic ? "italic" : "normal",
            lineHeight: 1.4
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

CaptionMuiFallback.displayName = "CaptionMuiFallback";

/**
 * Caption - A small secondary text component
 */
const CaptionInternal = forwardRef<HTMLElement, CaptionProps>((allProps, ref) => {
  const {
    size = "smaller",
    color = "secondary",
    italic = false,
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
    return <CaptionMuiFallback ref={ref} {...allProps} />;
  }

  const isKnownColor = Object.prototype.hasOwnProperty.call(SEMANTIC_COLOR_CLASS, color);
  const colorClass = isKnownColor ? SEMANTIC_COLOR_CLASS[color] : "nt-text--color-custom";
  const customColor = isKnownColor ? undefined : color;

  const mergedStyle: CssVarStyle | undefined =
    customColor !== undefined
      ? {
          "--nt-text-color": customColor,
          ...style
        }
      : (style as CssVarStyle | undefined);

  return React.createElement(
    component ?? "p",
    {
      ref,
      className: joinClassNames(
        "nt-caption",
        size === "small" && "nt-caption--small",
        italic && "nt-caption--italic",
        colorClass,
        noWrap && "nt-text--truncate",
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

export const Caption = memo(CaptionInternal);
Caption.displayName = "Caption";
