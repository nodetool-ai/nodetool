/**
 * Skeleton Component
 *
 * A loading placeholder primitive with semantic size presets and pure CSS
 * pulse/wave animations paired with `prefers-reduced-motion: reduce`.
 * Delegates to MUI Skeleton only when `sx`, Emotion `css-*` className, or
 * MUI `classes` are passed.
 */

import React, { memo } from "react";
import MuiSkeleton, {
  type SkeletonProps as MuiSkeletonProps
} from "@mui/material/Skeleton";
import { hasEmotionClassName, hasMuiSystemProps, joinClassNames } from "./Box.js";

export interface SkeletonProps extends MuiSkeletonProps {
  /** Preset size for common placeholder shapes */
  preset?: "text" | "avatar" | "thumbnail" | "card" | "button";
}

const PRESET_STYLES = {
  text: { variant: "text", width: "100%", height: 20 },
  avatar: { variant: "circular", width: 40, height: 40 },
  thumbnail: { variant: "rectangular", width: 80, height: 80 },
  card: { variant: "rectangular", width: "100%", height: 160 },
  button: { variant: "rectangular", width: 100, height: 36 }
} satisfies Record<
  NonNullable<SkeletonProps["preset"]>,
  {
    variant: NonNullable<MuiSkeletonProps["variant"]>;
    width: number | string;
    height: number | string;
  }
>;

/**
 * Skeleton - Loading placeholder
 */
const SkeletonInternal: React.FC<SkeletonProps> = (allProps) => {
  const {
    preset,
    variant,
    width,
    height,
    animation = "pulse",
    component,
    className,
    style,
    sx,
    classes,
    children,
    ...rest
  } = allProps;

  const presetStyles: Partial<
    (typeof PRESET_STYLES)[keyof typeof PRESET_STYLES]
  > = preset ? PRESET_STYLES[preset] : {};

  const resolvedVariant = variant ?? presetStyles.variant ?? "rectangular";
  const resolvedWidth = width ?? presetStyles.width;
  const resolvedHeight = height ?? presetStyles.height;

  if (
    sx !== undefined ||
    classes !== undefined ||
    hasEmotionClassName(className) ||
    hasMuiSystemProps(rest as Record<string, unknown>)
  ) {
    return (
      <MuiSkeleton
        variant={resolvedVariant}
        width={resolvedWidth}
        height={resolvedHeight}
        animation={animation}
        {...(component ? { component } : undefined)}
        className={className}
        style={style}
        sx={sx}
        classes={classes}
        {...rest}
      >
        {children}
      </MuiSkeleton>
    );
  }

  const mergedStyle: React.CSSProperties | undefined =
    resolvedWidth !== undefined || resolvedHeight !== undefined || style
      ? {
          ...(resolvedWidth !== undefined ? { width: resolvedWidth } : undefined),
          ...(resolvedHeight !== undefined ? { height: resolvedHeight } : undefined),
          ...style
        }
      : undefined;

  return React.createElement(
    component ?? "span",
    {
      className: joinClassNames(
        "nt-skeleton",
        `nt-skeleton--${resolvedVariant}`,
        animation !== false && `nt-skeleton--${animation}`,
        Boolean(children) && "nt-skeleton--with-children",
        className
      ),
      style: mergedStyle,
      "aria-hidden": children ? undefined : true,
      ...rest
    },
    children
  );
};

export const Skeleton = memo(SkeletonInternal);
Skeleton.displayName = "Skeleton";
