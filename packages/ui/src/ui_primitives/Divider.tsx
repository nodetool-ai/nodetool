/**
 * Divider Component
 *
 * A themed divider/separator with spacing variants rendered as semantic
 * `<hr>` / `<div role="separator">` with `@layer nt.components` CSS.
 */

import React, { forwardRef } from "react";
import { joinClassNames } from "./Box.js";

export interface DividerProps extends Omit<React.HTMLAttributes<HTMLElement>, "color"> {
  /** Spacing around the divider */
  spacing?: "none" | "compact" | "normal" | "comfortable" | "spacious";
  /** Visual variant */
  variant?: "full" | "inset" | "middle";
  /** Divider color */
  color?: "default" | "subtle" | "strong";
  /** Orientation */
  orientation?: "horizontal" | "vertical";
  /** Flex item (adjusts height to stretch in flex containers) */
  flexItem?: boolean;
  /** Position absolutely */
  absolute?: boolean;
  /** Text alignment when children are provided */
  textAlign?: "center" | "left" | "right";
  /** Polymorphic element override */
  component?: React.ElementType;
}

type DividerComponent = React.ForwardRefExoticComponent<
  Omit<DividerProps, "ref"> & React.RefAttributes<HTMLHRElement>
> & {
  muiSkipListHighlight?: boolean;
};

/**
 * Divider - A themed separator with spacing presets
 */
export const Divider: DividerComponent = forwardRef<HTMLHRElement, DividerProps>((allProps, ref) => {
  const {
    spacing = "none",
    variant = "full",
    color = "default",
    orientation = "horizontal",
    flexItem = false,
    absolute = false,
    textAlign = "center",
    component,
    role,
    className,
    children,
    ...rest
  } = allProps;

  const hasChildren = children !== undefined && children !== null && children !== false;
  const isVertical = orientation === "vertical";
  const elementType = component ?? (hasChildren || isVertical ? "div" : "hr");
  const resolvedRole = role ?? (elementType !== "hr" ? "separator" : undefined);
  const ariaOrientation =
    rest["aria-orientation"] ??
    (resolvedRole === "separator" && (elementType !== "hr" || isVertical) ? orientation : undefined);

  const variantClass =
    variant === "inset"
      ? "nt-divider--inset"
      : variant === "middle"
        ? isVertical
          ? "nt-divider--middle-vertical"
          : "nt-divider--middle-horizontal"
        : undefined;

  const spacingClass =
    spacing === "none"
      ? undefined
      : isVertical
        ? `nt-divider--mx-${spacing}`
        : `nt-divider--my-${spacing}`;

  const colorClass =
    color === "subtle"
      ? "nt-divider--color-subtle"
      : color === "strong"
        ? "nt-divider--color-strong"
        : undefined;

  return React.createElement(
    elementType,
    {
      ref,
      role: resolvedRole,
      "aria-orientation": ariaOrientation,
      className: joinClassNames(
        "nt-divider",
        isVertical && "nt-divider--vertical",
        flexItem && "nt-divider--flex-item",
        absolute && "nt-divider--absolute",
        hasChildren && "nt-divider--with-children",
        hasChildren && textAlign !== "center" && `nt-divider--text-${textAlign}`,
        variantClass,
        spacingClass,
        colorClass,
        className
      ),
      ...rest
    },
    hasChildren ? <span className="nt-divider__wrapper">{children}</span> : undefined
  );
});

Divider.displayName = "Divider";
// Preserve MenuList / List keyboard-navigation skipping when Divider sits inside a menu.
Divider.muiSkipListHighlight = true;
