/**
 * Stack Component
 *
 * A semantic vertical stack container with spacing between children.
 * Similar to MUI Stack but with simplified API optimized for vertical layouts.
 */

import React, { forwardRef } from "react";
import { Box as MuiBox, type BoxProps } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { isNumber, isString } from "../utils/typePredicates.js";
import {
  type CssVarStyle,
  hasEmotionClassName,
  hasMuiSystemProps,
  joinClassNames,
  resolveSpacingModifier
} from "./Box.js";

export interface StackProps extends Omit<BoxProps, "display" | "flexDirection"> {
  /** Spacing between children (theme spacing units) */
  spacing?: number;
  /** Padding (theme spacing units) */
  padding?: number | string;
  /** Divider element to render between children */
  divider?: React.ReactElement;
  /** Full width */
  fullWidth?: boolean;
}

/** The name React would show for an element's type: a tag, or a component name. */
const elementTypeName = (type: React.ReactElement["type"]): string => {
  if (isString(type)) {
    return type;
  }
  // `displayName` is a React convention, not part of the constructor type.
  const named: { name: string; displayName?: string } = type;
  return named.displayName || named.name || "component";
};

const getChildKey = (child: React.ReactNode, index: number): string | number => {
  if (React.isValidElement(child)) {
    if (child.key) {
      return child.key;
    }
    return `${elementTypeName(child.type)}-${index}`;
  }
  return index;
};

const StackMuiFallback = forwardRef<HTMLDivElement, StackProps>(
  ({ spacing = 0, padding, divider, fullWidth = false, sx, children, ...props }, ref) => {
    const theme = useTheme();
    const childArray = React.Children.toArray(children);

    return (
      <MuiBox
        ref={ref}
        sx={[
          {
            display: "flex",
            flexDirection: "column",
            gap: divider ? 0 : theme.spacing(spacing),
            padding: isNumber(padding) ? theme.spacing(padding) : padding,
            width: fullWidth ? "100%" : undefined
          },
          ...(Array.isArray(sx) ? sx : [sx])
        ]}
        {...props}
      >
        {divider
          ? childArray.map((child, index) => (
              <React.Fragment key={getChildKey(child, index)}>
                {child}
                {index < childArray.length - 1 && (
                  <MuiBox sx={{ my: theme.spacing(spacing / 2) }}>
                    {React.cloneElement(divider)}
                  </MuiBox>
                )}
              </React.Fragment>
            ))
          : children}
      </MuiBox>
    );
  }
);

StackMuiFallback.displayName = "StackMuiFallback";

/**
 * Stack - A vertical stack container with consistent spacing
 */
export const Stack = forwardRef<HTMLDivElement, StackProps>((allProps, ref) => {
  const {
    spacing = 0,
    padding,
    divider,
    fullWidth = false,
    sx,
    className,
    style,
    component,
    children,
    ...rest
  } = allProps;

  if (
    sx !== undefined ||
    hasEmotionClassName(className) ||
    hasMuiSystemProps(rest as Record<string, unknown>)
  ) {
    return <StackMuiFallback ref={ref} {...allProps} />;
  }

  const gapMod = divider ? {} : resolveSpacingModifier(spacing);
  const padMod = resolveSpacingModifier(padding);

  const gapClass =
    gapMod.token && gapMod.token !== "none"
      ? `nt-gap-${gapMod.token}`
      : gapMod.custom
        ? "nt-gap-custom"
        : undefined;

  const padClass = padMod.token
    ? `nt-pad-${padMod.token}`
    : padMod.custom
      ? "nt-pad-custom"
      : undefined;

  let mergedStyle: CssVarStyle | undefined = style as CssVarStyle | undefined;
  if (gapMod.custom !== undefined || padMod.custom !== undefined) {
    mergedStyle = {
      ...(gapMod.custom !== undefined ? { "--nt-flex-gap": gapMod.custom } : undefined),
      ...(padMod.custom !== undefined ? { "--nt-flex-pad": padMod.custom } : undefined),
      ...style
    };
  }

  const dividerMod = divider ? resolveSpacingModifier(spacing / 2) : undefined;
  const dividerClassName = dividerMod
    ? joinClassNames(
        "nt-stack-divider",
        dividerMod.token && dividerMod.token !== "none"
          ? `nt-stack-divider--my-${dividerMod.token}`
          : dividerMod.custom
            ? "nt-stack-divider--my-custom"
            : undefined
      )
    : undefined;
  const dividerStyle: CssVarStyle | undefined =
    dividerMod?.custom !== undefined
      ? { "--nt-stack-divider-my": dividerMod.custom }
      : undefined;

  const childArray = divider ? React.Children.toArray(children) : undefined;
  const content =
    divider && childArray
      ? childArray.map((child, index) => (
          <React.Fragment key={getChildKey(child, index)}>
            {child}
            {index < childArray.length - 1 && (
              <div className={dividerClassName} style={dividerStyle}>
                {React.cloneElement(divider)}
              </div>
            )}
          </React.Fragment>
        ))
      : children;

  return React.createElement(
    component ?? "div",
    {
      ref,
      className: joinClassNames(
        "nt-stack",
        gapClass,
        padClass,
        fullWidth && "nt-full-width",
        className
      ),
      style: mergedStyle,
      ...rest
    },
    content
  );
});

Stack.displayName = "Stack";
