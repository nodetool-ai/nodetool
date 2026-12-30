/**
 * TextLink Component
 *
 * A semantic link primitive with standardized external link handling and
 * consistent styling. Renders a semantic `<a>` or `<button>` styled via
 * `@layer nt.components`.
 */

import React, { forwardRef, memo } from "react";
import { cn } from "../editor_ui/editorUtils.js";
import { isString } from "../utils/typePredicates.js";

export interface TextLinkProps
  extends Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "color" | "onClick"> {
  /** Open link in new tab (adds target="_blank" and rel="noopener noreferrer") */
  external?: boolean;
  /** Underline behavior. Defaults to "hover". */
  underline?: "none" | "hover" | "always";
  /** Render as a button element instead of an anchor */
  asButton?: boolean;
  /** Semantic color variant */
  color?: string;
  /** Button type when `asButton` is true */
  type?: "button" | "submit" | "reset";
  /** Disabled state when `asButton` is true */
  disabled?: boolean;
  /** Click handler */
  onClick?: React.MouseEventHandler<HTMLElement>;
  /** Polymorphic element type */
  component?: React.ElementType;
}

const COLOR_CLASS_MAP: Readonly<Record<string, string | undefined>> = {
  primary: undefined,
  secondary: "nt-text-link--color-secondary",
  error: "nt-text-link--color-error",
  warning: "nt-text-link--color-warning",
  info: "nt-text-link--color-info",
  success: "nt-text-link--color-success",
  inherit: "nt-text-link--color-inherit",
  textPrimary: "nt-text-link--color-textPrimary",
  "text.primary": "nt-text-link--color-textPrimary",
  textSecondary: "nt-text-link--color-textSecondary",
  "text.secondary": "nt-text-link--color-textSecondary"
};

/**
 * TextLink - Consistent link with external-safe defaults
 *
 * @example
 * <TextLink href="https://example.com" external>
 *   Visit Example
 * </TextLink>
 */
const TextLinkInternal = forwardRef<HTMLElement, TextLinkProps>(
  (
    {
      external = false,
      underline = "hover",
      asButton = false,
      color,
      className,
      component,
      children,
      ...rest
    },
    ref
  ) => {
    const colorStr = isString(color) ? color : undefined;
    const colorClass = colorStr ? COLOR_CLASS_MAP[colorStr] : undefined;

    const linkClassName = cn(
      "nt-text-link",
      `nt-text-link--underline-${underline}`,
      asButton && "nt-text-link--button",
      colorClass,
      className
    );

    if (component) {
      return React.createElement(
        component,
        {
          ref,
          className: linkClassName,
          ...(external ? { target: "_blank", rel: "noopener noreferrer" } : undefined),
          ...rest
        },
        children
      );
    }

    if (asButton) {
      const { type, ...buttonRest } =
        rest as React.ButtonHTMLAttributes<HTMLButtonElement>;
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
  }
);

TextLinkInternal.displayName = "TextLink";

export const TextLink = memo(TextLinkInternal);
