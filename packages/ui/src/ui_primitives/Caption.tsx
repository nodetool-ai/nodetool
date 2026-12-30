/**
 * Caption Component
 *
 * A small secondary text component for captions, hints, and helper text.
 * Provides consistent styling for supplementary text content.
 */

import React, { memo, forwardRef } from "react";
import { type CssVarStyle, joinClassNames } from "./Box.js";

export interface CaptionProps extends Omit<React.HTMLAttributes<HTMLElement>, "color"> {
  /** Caption size variant */
  size?: "small" | "smaller";
  /** Text color variant */
  color?: "primary" | "secondary" | "error" | "warning" | "success" | "muted" | "inherit" | string;
  /** Italic text */
  italic?: boolean;
  /** Text alignment */
  align?: "inherit" | "left" | "center" | "right" | "justify";
  /** Truncate with ellipsis */
  noWrap?: boolean;
  /** Add bottom margin */
  gutterBottom?: boolean;
  /** Paragraph spacing */
  paragraph?: boolean;
  /** Polymorphic component type (e.g., "a" for anchor) */
  component?: React.ElementType;
  /** URL for anchor usage */
  href?: string;
  /** Link target */
  target?: string;
  /** Link rel attribute */
  rel?: string;
}

const SEMANTIC_COLOR_CLASS: Readonly<Record<string, string | undefined>> = {
  secondary: undefined,
  primary: "nt-text--color-primary",
  error: "nt-text--color-error",
  warning: "nt-text--color-warning",
  success: "nt-text--color-success",
  muted: "nt-text--color-muted",
  inherit: "nt-text--color-inherit"
};

const PALETTE_COLOR_VARS: Readonly<Record<string, string>> = {
  "text.primary": "var(--nt-color-text)",
  "text.secondary": "var(--nt-color-text-secondary)",
  "text.disabled": "var(--nt-color-text-disabled)",
  "primary.main": "var(--nt-color-primary)",
  "secondary.main": "var(--nt-color-secondary)",
  "error.main": "var(--nt-color-error)",
  "warning.main": "var(--nt-color-warning)",
  "success.main": "var(--nt-color-success)",
  "info.main": "var(--nt-color-info)"
};

const ALIGN_CLASS: Readonly<Record<string, string | undefined>> = {
  inherit: undefined,
  left: "nt-text--align-left",
  center: "nt-text--align-center",
  right: "nt-text--align-right",
  justify: "nt-text--align-justify"
};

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
    component,
    className,
    style,
    children,
    ...rest
  } = allProps;

  const isKnownColor = Object.prototype.hasOwnProperty.call(SEMANTIC_COLOR_CLASS, color);
  const colorClass = isKnownColor ? SEMANTIC_COLOR_CLASS[color] : "nt-text--color-custom";
  const customColor = isKnownColor ? undefined : (PALETTE_COLOR_VARS[color] ?? color);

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
