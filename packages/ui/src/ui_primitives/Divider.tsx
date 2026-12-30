/**
 * Divider Component
 *
 * A themed divider/separator with spacing variants.
 * Renders semantic `<hr>` / `<div role="separator">` with `@layer nt.components`
 * CSS on the fast path, delegating to MUI `Divider` when `sx`, Emotion `css-*`
 * className, `children`, `classes`, `light`, or MUI system props are passed.
 */

import React, { forwardRef } from "react";
import { Divider as MuiDivider, type DividerProps as MuiDividerProps } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { hasEmotionClassName, hasMuiSystemProps, joinClassNames } from "./Box.js";

export interface DividerProps extends Omit<MuiDividerProps, "variant"> {
  /** Spacing around the divider */
  spacing?: "none" | "compact" | "normal" | "comfortable" | "spacious";
  /** Visual variant */
  variant?: "full" | "inset" | "middle";
  /** Divider color */
  color?: "default" | "subtle" | "strong";
}

const SPACING_MAP = {
  none: 0,
  compact: 0.5,
  normal: 1,
  comfortable: 2,
  spacious: 3
} as const;

const VARIANT_MAP = {
  full: "fullWidth",
  inset: "inset",
  middle: "middle"
} as const;

const DividerMuiFallback = forwardRef<HTMLHRElement, DividerProps>(
  ({ spacing = "none", variant = "full", color = "default", orientation, sx, ...props }, ref) => {
    const theme = useTheme();
    const spacingValue = SPACING_MAP[spacing];
    const isVertical = orientation === "vertical";

    const colorMap = {
      default: theme.vars.palette.divider,
      subtle: `${theme.vars.palette.divider}80`,
      strong: theme.vars.palette.text.secondary
    };

    return (
      <MuiDivider
        ref={ref}
        orientation={orientation}
        variant={VARIANT_MAP[variant]}
        sx={[
          {
            my: !isVertical ? spacingValue : undefined,
            mx: isVertical ? spacingValue : undefined,
            borderColor: colorMap[color]
          },
          ...(Array.isArray(sx) ? sx : [sx])
        ]}
        {...props}
      />
    );
  }
);

DividerMuiFallback.displayName = "DividerMuiFallback";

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
    light = false,
    textAlign: _textAlign,
    component,
    role,
    classes,
    className,
    sx,
    children,
    ...rest
  } = allProps;

  const hasChildren = children !== undefined && children !== null && children !== false;

  if (
    sx !== undefined ||
    classes !== undefined ||
    light ||
    hasChildren ||
    hasEmotionClassName(className) ||
    hasMuiSystemProps(rest as Record<string, unknown>)
  ) {
    return <DividerMuiFallback ref={ref} {...allProps} />;
  }

  const isVertical = orientation === "vertical";
  const elementType = component ?? (isVertical ? "div" : "hr");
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

  return React.createElement(elementType, {
    ref,
    role: resolvedRole,
    "aria-orientation": ariaOrientation,
    className: joinClassNames(
      "nt-divider",
      isVertical && "nt-divider--vertical",
      flexItem && "nt-divider--flex-item",
      absolute && "nt-divider--absolute",
      variantClass,
      spacingClass,
      colorClass,
      className
    ),
    ...rest
  });
});

Divider.displayName = "Divider";
// Preserve MUI MenuList / List keyboard-navigation skipping when Divider sits inside a menu.
Divider.muiSkipListHighlight = true;
