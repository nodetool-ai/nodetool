/**
 * TruncatedText Component
 *
 * Text that automatically truncates with an ellipsis when it overflows.
 * Supports single-line truncation and multi-line clamping.
 */

import React, { forwardRef } from "react";
import { Typography, type TypographyProps } from "@mui/material";
import {
  type CssVarStyle,
  hasEmotionClassName,
  hasMuiSystemProps,
  joinClassNames
} from "./Box.js";
import { Tooltip } from "./Tooltip.js";
import { isString } from "../utils/typePredicates.js";

export interface TruncatedTextProps extends TypographyProps {
  /** Maximum number of lines before clamping (default: 1 for single-line ellipsis) */
  maxLines?: number;
  /** Show full text in a tooltip on hover */
  showTooltip?: boolean;
  /** Tooltip placement */
  tooltipPlacement?: "top" | "bottom" | "left" | "right";
}

const SUPPORTED_VARIANTS: ReadonlySet<string> = new Set([
  "body1",
  "body2",
  "caption",
  "subtitle1",
  "subtitle2",
  "h6",
  "inherit"
]);

const SEMANTIC_COLOR_CLASS: Readonly<Record<string, string>> = {
  inherit: "nt-text--color-inherit",
  primary: "nt-text--color-primary",
  secondary: "nt-text--color-secondary",
  "text.secondary": "nt-text--color-secondary",
  textSecondary: "nt-text--color-secondary",
  "text.disabled": "nt-text--color-muted",
  error: "nt-text--color-error",
  warning: "nt-text--color-warning",
  success: "nt-text--color-success"
};

/**
 * TruncatedText - Text with automatic ellipsis truncation
 */
export const TruncatedText = forwardRef<HTMLSpanElement, TruncatedTextProps>(
  (allProps, ref) => {
    const {
      maxLines = 1,
      showTooltip = false,
      tooltipPlacement = "top",
      variant = "body1",
      color,
      align,
      gutterBottom,
      paragraph,
      noWrap: _noWrap,
      variantMapping,
      classes,
      component,
      className,
      style,
      sx,
      children,
      ...rest
    } = allProps;

    const unsupportedColor =
      color !== undefined && !(isString(color) && color in SEMANTIC_COLOR_CLASS);
    const unsupportedVariant =
      variant !== undefined && !SUPPORTED_VARIANTS.has(variant);

    const needsMuiFallback =
      sx !== undefined ||
      classes !== undefined ||
      variantMapping !== undefined ||
      unsupportedColor ||
      unsupportedVariant ||
      hasEmotionClassName(className) ||
      hasMuiSystemProps(rest as Record<string, unknown>);

    let content: React.ReactElement;

    if (needsMuiFallback) {
      const truncateStyles =
        maxLines === 1
          ? {
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap" as const
            }
          : {
              display: "-webkit-box",
              WebkitLineClamp: maxLines,
              WebkitBoxOrient: "vertical" as const,
              overflow: "hidden",
              textOverflow: "ellipsis"
            };

      content = (
        <Typography
          ref={ref}
          variant={variant}
          color={color}
          align={align}
          gutterBottom={gutterBottom}
          paragraph={paragraph}
          variantMapping={variantMapping}
          classes={classes}
          className={className}
          style={style}
          {...(component ? { component } : undefined)}
          sx={[truncateStyles, ...(Array.isArray(sx) ? sx : sx ? [sx] : [])]}
          {...rest}
        >
          {children}
        </Typography>
      );
    } else {
      const tag = component ?? (variant === "caption" ? "span" : "p");
      const mergedStyle: CssVarStyle | undefined =
        maxLines > 1 || style
          ? {
              ...(maxLines > 1
                ? { "--nt-truncate-lines": String(maxLines) }
                : undefined),
              ...style
            }
          : undefined;

      content = React.createElement(
        tag,
        {
          ref,
          className: joinClassNames(
            "nt-truncated-text",
            maxLines === 1
              ? "nt-truncated-text--single"
              : "nt-truncated-text--clamp",
            variant && variant !== "inherit" && `nt-truncated-text--variant-${variant}`,
            isString(color) && SEMANTIC_COLOR_CLASS[color],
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
    }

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
