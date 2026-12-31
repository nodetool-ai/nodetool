/**
 * TruncatedText Component
 *
 * Text that automatically truncates with an ellipsis when it overflows.
 * Supports single-line truncation and multi-line clamping.
 */

import React, { forwardRef } from "react";
import { type CssVarStyle, joinClassNames } from "./Box.js";
import { Tooltip } from "./Tooltip.js";
import { isString } from "../utils/typePredicates.js";

export type TruncatedTextVariant =
  | "body1"
  | "body2"
  | "caption"
  | "subtitle1"
  | "subtitle2"
  | "h6"
  | "inherit";

export interface TruncatedTextProps
  extends Omit<React.HTMLAttributes<HTMLElement>, "color"> {
  /** Maximum number of lines before clamping (default: 1 for single-line ellipsis) */
  maxLines?: number;
  /** Show full text in a tooltip on hover */
  showTooltip?: boolean;
  /** Tooltip placement */
  tooltipPlacement?: "top" | "bottom" | "left" | "right";
  /** Typography variant */
  variant?: TruncatedTextVariant;
  /** Text color token or CSS color */
  color?: string;
  /** Text alignment */
  align?: "inherit" | "left" | "center" | "right" | "justify";
  /** Bottom margin spacing */
  gutterBottom?: boolean;
  /** Paragraph bottom margin spacing */
  paragraph?: boolean;
  /** Retained for prop compatibility */
  noWrap?: boolean;
  /** Polymorphic root element */
  component?: React.ElementType;
}

const SEMANTIC_COLOR_CLASS: Readonly<Record<string, string>> = {
  inherit: "nt-text--color-inherit",
  primary: "nt-text--color-primary",
  "primary.main": "nt-text--color-primary",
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
  "success.main": "nt-text--color-success"
};

/**
 * TruncatedText - Text with automatic ellipsis truncation
 */
export const TruncatedText = forwardRef<HTMLSpanElement, TruncatedTextProps>(
  (
    {
      maxLines = 1,
      showTooltip = false,
      tooltipPlacement = "top",
      variant = "body1",
      color,
      align,
      gutterBottom,
      paragraph,
      noWrap: _noWrap,
      component,
      className,
      style,
      children,
      ...rest
    },
    ref
  ) => {
    const isKnownColor =
      isString(color) &&
      Object.prototype.hasOwnProperty.call(SEMANTIC_COLOR_CLASS, color);
    const colorClass = isKnownColor
      ? SEMANTIC_COLOR_CLASS[color]
      : color !== undefined
        ? "nt-text--color-custom"
        : undefined;
    const customColor = !isKnownColor && isString(color) ? color : undefined;

    const tag = component ?? (variant === "caption" ? "span" : "p");
    const mergedStyle: CssVarStyle | undefined =
      maxLines > 1 || customColor !== undefined || style
        ? {
            ...(maxLines > 1
              ? { "--nt-truncate-lines": String(maxLines) }
              : undefined),
            ...(customColor !== undefined
              ? { "--nt-text-color": customColor }
              : undefined),
            ...style
          }
        : undefined;

    const content = React.createElement(
      tag,
      {
        ref,
        className: joinClassNames(
          "nt-truncated-text",
          maxLines === 1
            ? "nt-truncated-text--single"
            : "nt-truncated-text--clamp",
          variant &&
            variant !== "inherit" &&
            `nt-truncated-text--variant-${variant}`,
          colorClass,
          align && align !== "inherit" && `nt-text--align-${align}`,
          gutterBottom && "nt-text--gutter-bottom",
          paragraph && "nt-text--paragraph",
          className
        ),
        style: mergedStyle,
        ...rest
      },
      children
    );

    if (showTooltip && isString(children)) {
      return (
        <Tooltip title={children} placement={tooltipPlacement}>
          {content}
        </Tooltip>
      );
    }

    return content;
  }
);

TruncatedText.displayName = "TruncatedText";
