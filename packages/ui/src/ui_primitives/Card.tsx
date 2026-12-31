/**
 * Card Component
 *
 * A card component with standardized styling, elevation, and padding rendered
 * as semantic HTML styled via `@layer nt.components`.
 */

import React, { memo, forwardRef, type CSSProperties, type ReactNode } from "react";
import { cn } from "../editor_ui/editorUtils.js";
import type { BoxProps } from "./Box.js";
import { getSpacingPx } from "./spacing.js";
import { Text } from "./Text.js";
import { activateOnKey } from "./keyboardActivation.js";
import { isNumber } from "../utils/typePredicates.js";

type CardCssVars = CSSProperties & {
  "--nt-card-padding"?: string;
  "--nt-card-elev-y"?: string;
  "--nt-card-elev-blur"?: string;
  "--nt-card-elev-alpha"?: string;
};

export interface CardProps extends BoxProps {
  /**
   * Padding size variant. Defaults to "normal", or "none" for the `inline`
   * variant, whose header, body and actions rows carry their own padding.
   */
  padding?: "none" | "compact" | "normal" | "comfortable" | "spacious" | number;
  /** Elevation/shadow level (0-24) */
  elevation?: number;
  /** Border variant */
  variant?: "default" | "outlined" | "elevated" | "inline";
  /**
   * Semantic tint, `inline` variant only. `info` frames the card in the info
   * colour on a faint info wash (a proposal awaiting review). `warning` adds a
   * 3px warning edge (something that needs a decision). Never decorative.
   */
  tone?: "default" | "info" | "warning";
  /** Corner radius. Defaults to "md", or "lg" for the `inline` variant. */
  radius?: "sm" | "md" | "lg";
  /** Hover effect */
  hoverable?: boolean;
  /** Clickable card */
  clickable?: boolean;
  /** Render as another element, e.g. "button" or "article" */
  component?: React.ElementType;
  /** Button type, for `component="button"` */
  type?: "button" | "submit" | "reset";
}

/**
 * Card - A card component with standardized styling
 */
const CardInternal = forwardRef<HTMLDivElement, CardProps>(
  (
    {
      padding,
      elevation = 1,
      variant = "default",
      tone = "default",
      radius,
      hoverable = false,
      clickable = false,
      className,
      style,
      component,
      children,
      onClick,
      ...props
    },
    ref
  ) => {
    const isInline = variant === "inline";
    const resolvedPadding = padding ?? (isInline ? "none" : "normal");
    const resolvedRadius = radius ?? (isInline ? "lg" : "md");
    const hasElevationShadow = variant === "elevated" && elevation > 0;

    let mergedStyle: CardCssVars | undefined = style;
    if (isNumber(resolvedPadding) || hasElevationShadow) {
      const dynamicStyle: CardCssVars = {};
      if (isNumber(resolvedPadding)) {
        dynamicStyle["--nt-card-padding"] = getSpacingPx(resolvedPadding);
      }
      if (hasElevationShadow) {
        const shadowIntensity = Math.min(elevation / 24, 1);
        dynamicStyle["--nt-card-elev-y"] = `${elevation}px`;
        dynamicStyle["--nt-card-elev-blur"] = `${elevation * 2}px`;
        dynamicStyle["--nt-card-elev-alpha"] = String(0.2 * shadowIntensity);
      }
      mergedStyle = { ...dynamicStyle, ...style };
    }

    return React.createElement(
      component ?? "div",
      {
        ref,
        onClick,
        role: clickable ? "button" : undefined,
        tabIndex: clickable ? 0 : undefined,
        onKeyDown: clickable
          ? activateOnKey<HTMLDivElement>((event) => event.currentTarget.click())
          : undefined,
        className: cn(
          "nt-card",
          isNumber(resolvedPadding)
            ? "nt-card--padded"
            : `nt-card--padding-${resolvedPadding}`,
          `nt-card--radius-${resolvedRadius}`,
          variant === "outlined" && "nt-card--outlined",
          isInline && "nt-card--inline",
          isInline && tone !== "default" && `nt-card--tone-${tone}`,
          hasElevationShadow && "nt-card--elevated",
          clickable && "nt-card--clickable",
          (hoverable || clickable) && "nt-card--interactive",
          className
        ),
        style: mergedStyle,
        ...props
      },
      children
    );
  }
);

export const Card = memo(CardInternal);
Card.displayName = "Card";

export interface CardHeaderProps extends Omit<BoxProps, "title"> {
  /** Leading icon, already sized and tinted by the caller. */
  icon?: ReactNode;
  title: ReactNode;
  /** Secondary line under the title. */
  subtitle?: ReactNode;
  /** Trailing content, pushed to the right edge (an id, a badge). */
  trailing?: ReactNode;
  /** Draw a divider under the header. */
  divided?: boolean;
}

/** Header row of an `inline` Card: icon, title (+ subtitle), trailing slot. */
export const CardHeader = memo(function CardHeader({
  icon,
  title,
  subtitle,
  trailing,
  divided = false,
  className,
  component,
  ...props
}: CardHeaderProps) {
  return React.createElement(
    component ?? "div",
    {
      className: cn(
        "nt-card-header",
        divided && "nt-card-header--divided",
        className
      ),
      ...props
    },
    icon,
    <div className="nt-card-header-content">
      <Text component="div" size="small" weight={600}>
        {title}
      </Text>
      {subtitle && (
        <Text component="div" size="smaller" color="secondary">
          {subtitle}
        </Text>
      )}
    </div>,
    trailing
  );
});

/** Body of an `inline` Card. */
export const CardBody = memo(function CardBody({
  className,
  component,
  ...props
}: BoxProps) {
  return React.createElement(component ?? "div", {
    className: cn("nt-card-body", className),
    ...props
  });
});

/** Actions row of an `inline` Card, separated from the body by a divider. */
export const CardActions = memo(function CardActions({
  className,
  component,
  ...props
}: BoxProps) {
  return React.createElement(component ?? "div", {
    className: cn("nt-card-actions", className),
    ...props
  });
});
