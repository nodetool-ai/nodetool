/**
 * TextLink Component
 *
 * A semantic link primitive with standardized external link handling and
 * consistent styling. Renders a semantic `<a>` or `<button>` styled via
 * `@layer nt.components` on the fast path, and falls back to MUI `Link` when
 * `sx`, an Emotion `css-*` className, MUI `classes`, a Typography `variant`,
 * a dotted palette `color`, or MUI system props are passed.
 */

import React, { forwardRef, memo } from "react";
import MuiLink, { LinkProps as MuiLinkProps } from "@mui/material/Link";
import { useTheme } from "@mui/material/styles";
import { cn } from "../editor_ui/editorUtils.js";
import {
  hasEmotionClassName,
  hasMuiSystemProps,
  isDottedPaletteColor
} from "./Box.js";
import { isString } from "../utils/typePredicates.js";

export interface TextLinkProps extends Omit<MuiLinkProps, "underline"> {
  /** Open link in new tab (adds target="_blank" and rel="noopener noreferrer") */
  external?: boolean;
  /** Underline behavior. Defaults to "hover". */
  underline?: "none" | "hover" | "always";
  /** Render as a button element instead of an anchor */
  asButton?: boolean;
}

const KNOWN_LINK_COLORS: ReadonlySet<string> = new Set([
  "primary",
  "secondary",
  "error",
  "warning",
  "info",
  "success",
  "inherit",
  "textPrimary",
  "textSecondary"
]);

const TextLinkMuiFallback = forwardRef<HTMLElement, TextLinkProps>(
  (
    {
      external = false,
      underline = "hover",
      asButton = false,
      sx,
      children,
      ...props
    },
    ref
  ) => {
    const theme = useTheme();

    const externalProps = external
      ? { target: "_blank", rel: "noopener noreferrer" }
      : {};

    return (
      <MuiLink
        ref={ref as React.Ref<HTMLAnchorElement>}
        component={asButton ? "button" : "a"}
        underline={underline}
        sx={{
          color: theme.vars.palette.primary.main,
          cursor: "pointer",
          ...(asButton && {
            background: "none",
            border: "none",
            padding: 0,
            font: "inherit"
          }),
          ...sx
        }}
        {...externalProps}
        {...props}
      >
        {children}
      </MuiLink>
    );
  }
);

TextLinkMuiFallback.displayName = "TextLinkMuiFallback";

/**
 * TextLink - Consistent link with external-safe defaults
 *
 * @example
 * <TextLink href="https://example.com" external>
 *   Visit Example
 * </TextLink>
 */
const TextLinkInternal = forwardRef<HTMLElement, TextLinkProps>((allProps, ref) => {
  const {
    external = false,
    underline = "hover",
    asButton = false,
    color,
    variant,
    className,
    sx,
    classes,
    TypographyClasses,
    gutterBottom,
    noWrap,
    align,
    variantMapping: _variantMapping,
    children,
    ...rest
  } = allProps;

  const colorStr = isString(color) ? color : undefined;
  const unknownColor =
    colorStr !== undefined &&
    (!KNOWN_LINK_COLORS.has(colorStr) || isDottedPaletteColor(colorStr));

  if (
    sx !== undefined ||
    hasEmotionClassName(className) ||
    classes !== undefined ||
    TypographyClasses !== undefined ||
    variant !== undefined ||
    gutterBottom !== undefined ||
    noWrap !== undefined ||
    align !== undefined ||
    unknownColor ||
    hasMuiSystemProps(rest as Record<string, unknown>)
  ) {
    return <TextLinkMuiFallback ref={ref} {...allProps} />;
  }

  const linkClassName = cn(
    "nt-text-link",
    `nt-text-link--underline-${underline}`,
    asButton && "nt-text-link--button",
    colorStr && colorStr !== "primary" && `nt-text-link--color-${colorStr}`,
    className
  );

  if (asButton) {
    const {
      type,
      ...buttonRest
    } = rest as React.ButtonHTMLAttributes<HTMLButtonElement>;
    return (
      <button
        ref={ref as React.Ref<HTMLButtonElement>}
        type={type ?? "button"}
        className={linkClassName}
        {...buttonRest}
      >
        {children}
      </button>
    );
  }

  const externalProps = external
    ? { target: "_blank", rel: "noopener noreferrer" }
    : {};

  return (
    <a
      ref={ref as React.Ref<HTMLAnchorElement>}
      className={linkClassName}
      {...externalProps}
      {...(rest as React.AnchorHTMLAttributes<HTMLAnchorElement>)}
    >
      {children}
    </a>
  );
});

TextLinkInternal.displayName = "TextLink";

export const TextLink = memo(TextLinkInternal);
