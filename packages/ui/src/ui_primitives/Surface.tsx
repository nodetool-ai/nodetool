/**
 * Surface Component
 *
 * A semantic container for elevated or contained surfaces. Renders a plain
 * HTML element styled via `@layer nt.components` when no `sx` or Emotion
 * styling is passed, and delegates to MUI Paper otherwise so caller `@layer mui`
 * overrides are never beaten by `@layer nt.components`.
 */

import React, { memo, forwardRef, type CSSProperties } from "react";
import { Paper, type PaperProps } from "@mui/material";
import { useTheme, type Theme } from "@mui/material/styles";
import { cn } from "../editor_ui/editorUtils.js";
import { getSpacingPx } from "./spacing.js";
import { isNumber } from "../utils/typePredicates.js";

const EMOTION_CLASS_RE = /\bcss-[a-z0-9]+/i;

const hasEmotionClass = (className?: string): boolean =>
  typeof className === "string" && EMOTION_CLASS_RE.test(className);

type SurfaceCssVars = CSSProperties & {
  "--nt-surface-padding"?: string;
};

export interface SurfaceProps extends Omit<PaperProps, "elevation"> {
  /** Elevation level (0-4). 0 = flat with border, 1-4 = shadow depth */
  elevation?: 0 | 1 | 2 | 3 | 4;
  /** Padding (theme spacing units) */
  padding?: number | string;
  /** Border radius preset */
  rounded?: "none" | "small" | "medium" | "large";
  /** Whether to show a subtle border */
  bordered?: boolean;
  /** Background variant */
  background?: "default" | "paper" | "transparent";
  /** Render as another element, e.g. "section" or "article" */
  component?: React.ElementType;
}

const RADIUS_MAP = {
  none: "none",
  small: "sm",
  medium: "lg",
  large: "xxl"
} satisfies Record<
  NonNullable<SurfaceProps["rounded"]>,
  keyof Theme["rounded"] | "none"
>;

const MuiSurfaceFallback = forwardRef<HTMLDivElement, SurfaceProps>(
  (
    {
      elevation = 0,
      padding,
      rounded = "medium",
      bordered = false,
      background = "paper",
      component,
      sx,
      children,
      ...props
    },
    ref
  ) => {
    const theme = useTheme();
    const radiusKey = RADIUS_MAP[rounded];

    // Read backgrounds from theme.vars (CSS variables) so the active color
    // scheme is honored. theme.palette.* is baked from the default scheme at
    // createTheme time, so it would force the light value even in dark mode.
    const palette = theme.vars?.palette ?? theme.palette;
    const bgMap = {
      default: palette.background.default,
      paper: palette.background.paper,
      transparent: "transparent"
    };

    return (
      <Paper
        ref={ref}
        elevation={elevation}
        {...(component ? { component } : {})}
        sx={{
          borderRadius: radiusKey === "none" ? 0 : theme.rounded[radiusKey],
          padding: isNumber(padding) ? theme.spacing(padding) : padding,
          backgroundColor: bgMap[background],
          ...(bordered && {
            border: `1px solid ${palette.divider}`
          }),
          ...(elevation === 0 && {
            boxShadow: "none"
          }),
          ...sx
        }}
        {...props}
      >
        {children}
      </Paper>
    );
  }
);

MuiSurfaceFallback.displayName = "MuiSurfaceFallback";

/**
 * Surface - A themed container surface
 *
 * @example
 * // Flat bordered surface
 * <Surface bordered padding={2}>
 *   <Text>Content on a flat surface</Text>
 * </Surface>
 *
 * @example
 * // Elevated surface
 * <Surface elevation={2} rounded="medium" padding={3}>
 *   <Text>Elevated content</Text>
 * </Surface>
 *
 * @example
 * // Transparent surface with border
 * <Surface bordered background="transparent" rounded="small" padding={1.5}>
 *   <CodeBlock />
 * </Surface>
 */
export const Surface = memo(
  forwardRef<HTMLDivElement, SurfaceProps>(
    (
      {
        elevation = 0,
        padding,
        rounded = "medium",
        bordered = false,
        background = "paper",
        sx,
        className,
        style,
        component,
        square,
        variant,
        classes,
        children,
        ...props
      },
      ref
    ) => {
      const needsMuiFallback =
        sx !== undefined ||
        hasEmotionClass(className) ||
        square !== undefined ||
        variant !== undefined ||
        classes !== undefined;

      if (needsMuiFallback) {
        return (
          <MuiSurfaceFallback
            ref={ref}
            elevation={elevation}
            padding={padding}
            rounded={rounded}
            bordered={bordered}
            background={background}
            sx={sx}
            className={className}
            style={style}
            component={component}
            square={square}
            variant={variant}
            classes={classes}
            {...props}
          >
            {children}
          </MuiSurfaceFallback>
        );
      }

      const resolvedPadding =
        padding === undefined
          ? undefined
          : isNumber(padding)
            ? getSpacingPx(padding)
            : padding;
      const mergedStyle: SurfaceCssVars | undefined =
        resolvedPadding !== undefined
          ? { "--nt-surface-padding": resolvedPadding, ...style }
          : style;

      return React.createElement(
        component ?? "div",
        {
          ref,
          className: cn(
            "nt-surface",
            `nt-surface--bg-${background}`,
            `nt-surface--rounded-${rounded}`,
            `nt-surface--elevation-${elevation}`,
            bordered && "nt-surface--bordered",
            resolvedPadding !== undefined && "nt-surface--padded",
            className
          ),
          style: mergedStyle,
          ...props
        },
        children
      );
    }
  )
);

Surface.displayName = "Surface";
