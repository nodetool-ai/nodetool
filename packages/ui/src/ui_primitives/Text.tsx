/**
 * Text Component
 *
 * A flexible text component with size, color, and weight variants.
 * Simplifies common typography patterns across the application.
 */

import React, { forwardRef } from "react";
import { type CssVarStyle, joinClassNames } from "./Box.js";

export interface TextProps
  extends Omit<React.HTMLAttributes<HTMLElement>, "color"> {
  /** Text size variant — five sizes (22/18/15/13/11px), no aliases */
  size?: "giant" | "big" | "normal" | "small" | "smaller";
  /** Text color variant */
  color?:
    | "primary"
    | "secondary"
    | "error"
    | "warning"
    | "success"
    | "inherit"
    | string;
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
  /** Text alignment */
  align?: "inherit" | "left" | "center" | "right" | "justify";
  /** Single-line ellipsis truncation alias */
  noWrap?: boolean;
  /** Bottom margin spacing */
  gutterBottom?: boolean;
  /** Paragraph bottom margin spacing */
  paragraph?: boolean;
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
  /** `htmlFor` attribute when rendered with `component="label"` */
  htmlFor?: string;
}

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

const SIZE_CLASS: Readonly<
  Record<NonNullable<TextProps["size"]>, string | undefined>
> = {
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
  "text.primary": "nt-text--color-inherit",
  "text.secondary": "nt-text--color-secondary",
  textSecondary: "nt-text--color-secondary",
  "text.disabled": "nt-text--color-muted",
  error: "nt-text--color-error",
  "error.main": "nt-text--color-error",
  warning: "nt-text--color-warning",
  "warning.main": "nt-text--color-warning",
  success: "nt-text--color-success",
  "success.main": "nt-text--color-success",
  "primary.main": "nt-text--color-primary"
};

const ALIGN_CLASS: Readonly<Record<string, string | undefined>> = {
  inherit: undefined,
  left: "nt-text--align-left",
  center: "nt-text--align-center",
  right: "nt-text--align-right",
  justify: "nt-text--align-justify"
};

/**
 * Text - A flexible text component with theme-aware styling
 */
export const Text = forwardRef<HTMLElement, TextProps>(
  (
    {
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
      component,
      className,
      style,
      children,
      ...rest
    },
    ref
  ) => {
    const defaultWeight = family === "secondary" ? 400 : SANS_WEIGHTS[size];
    const resolvedWeight = weight === "normal" ? 400 : weight ?? defaultWeight;
    const weightClass =
      resolvedWeight === 500
        ? "nt-text--weight-500"
        : resolvedWeight === 600
          ? "nt-text--weight-600"
          : undefined;

    const isKnownColor = Object.prototype.hasOwnProperty.call(
      SEMANTIC_COLOR_CLASS,
      color
    );
    const colorClass = isKnownColor
      ? SEMANTIC_COLOR_CLASS[color]
      : "nt-text--color-custom";
    const customColor = isKnownColor ? undefined : color;

    let mergedStyle: CssVarStyle | undefined = style as CssVarStyle | undefined;
    if (customColor !== undefined || lineClamp) {
      mergedStyle = {
        ...(customColor !== undefined
          ? { "--nt-text-color": customColor }
          : undefined),
        ...(lineClamp
          ? { "--nt-text-line-clamp": String(lineClamp) }
          : undefined),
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
          lineClamp
            ? "nt-text--line-clamp"
            : (truncate || noWrap) && "nt-text--truncate",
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
  }
);

Text.displayName = "Text";
