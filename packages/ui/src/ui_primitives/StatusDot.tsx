/**
 * StatusDot
 *
 * A plain filled circle that carries a state by colour alone: unsaved,
 * generating, failed, connected. For a dot with a label use `SaveState` or
 * `StatusIndicator`. Tone comes from the theme palette. `pulse` breathes the
 * dot on `MOTION.pulse` and stops under `prefers-reduced-motion`.
 *
 * Decorative by default (`aria-hidden`). Pass `label` when the dot is the only
 * carrier of the state, which makes it an `img` with that name.
 *
 * @example
 * <StatusDot tone="warning" label="Unsaved changes" />
 * <StatusDot tone="primary" pulse size="medium" />
 */

import React, { forwardRef } from "react";
import { keyframes } from "@emotion/react";
import { cn } from "../editor_ui/editorUtils.js";
import { Box, type BoxProps } from "./Box.js";
import { SPACING, getSpacingPx } from "./spacing.js";
import { BORDER_RADIUS, MOTION, reducedMotion } from "./tokens.js";

const EMOTION_CLASS_RE = /\bcss-[a-z0-9]+/i;

const MUI_SYSTEM_PROP_KEYS = new Set([
  "m", "mt", "mr", "mb", "ml", "mx", "my",
  "margin", "marginTop", "marginRight", "marginBottom", "marginLeft", "marginX", "marginY",
  "marginInline", "marginInlineStart", "marginInlineEnd", "marginBlock", "marginBlockStart", "marginBlockEnd",
  "p", "pt", "pr", "pb", "pl", "px", "py",
  "padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "paddingX", "paddingY",
  "paddingInline", "paddingInlineStart", "paddingInlineEnd", "paddingBlock", "paddingBlockStart", "paddingBlockEnd",
  "display", "overflow", "textOverflow", "visibility", "whiteSpace",
  "flexDirection", "flexWrap", "justifyContent", "alignItems", "alignContent",
  "order", "flex", "flexGrow", "flexShrink", "alignSelf", "gap", "rowGap", "columnGap",
  "width", "maxWidth", "minWidth", "height", "maxHeight", "minHeight", "boxSizing",
  "position", "zIndex", "top", "right", "bottom", "left",
  "bgcolor", "border", "borderTop", "borderRight", "borderBottom", "borderLeft",
  "borderColor", "borderRadius", "boxShadow", "color",
  "fontFamily", "fontSize", "fontStyle", "fontWeight", "letterSpacing", "lineHeight",
  "textAlign", "textTransform", "typography"
]);

const hasEmotionClass = (className?: string): boolean =>
  typeof className === "string" && EMOTION_CLASS_RE.test(className);

const hasMuiSystemProps = (props: Record<string, unknown>): boolean => {
  for (const key of Object.keys(props)) {
    if (MUI_SYSTEM_PROP_KEYS.has(key) && props[key] !== undefined) {
      return true;
    }
  }
  return false;
};

export type StatusDotTone =
  | "primary"
  | "secondary"
  | "success"
  | "warning"
  | "error"
  | "info"
  | "neutral";

export interface StatusDotProps extends Omit<BoxProps, "children"> {
  /** Palette tone. `neutral` is the secondary text colour. @default "neutral" */
  tone?: StatusDotTone;
  /** `small` is 6px, `medium` is 8px. @default "small" */
  size?: "small" | "medium";
  /** Breathe the dot to show ongoing work. @default false */
  pulse?: boolean;
  /** Accessible name. Without it the dot is hidden from assistive tech. */
  label?: string;
}

const breathe = keyframes`
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
`;

const TONE_COLOR: Record<StatusDotTone, string> = {
  primary: "primary.main",
  secondary: "secondary.main",
  success: "success.main",
  warning: "warning.main",
  error: "error.main",
  info: "info.main",
  neutral: "text.secondary"
};

export const StatusDot = forwardRef<HTMLSpanElement, StatusDotProps>(
  (
    {
      tone = "neutral",
      size = "small",
      pulse = false,
      label,
      sx,
      className,
      component,
      ...props
    },
    ref
  ) => {
    const needsMuiFallback =
      sx !== undefined ||
      hasEmotionClass(className) ||
      hasMuiSystemProps(props as Record<string, unknown>);

    if (needsMuiFallback) {
      const side = getSpacingPx(size === "small" ? SPACING.sm : SPACING.md);
      return (
        <Box
          ref={ref}
          component={component ?? "span"}
          className={className}
          role={label ? "img" : undefined}
          aria-label={label}
          aria-hidden={label ? undefined : true}
          sx={[
            {
              display: "inline-block",
              width: side,
              height: side,
              flexShrink: 0,
              borderRadius: BORDER_RADIUS.circle,
              bgcolor: TONE_COLOR[tone]
            },
            pulse && {
              animation: `${breathe} ${MOTION.pulse} infinite`,
              ...reducedMotion({ animation: "none" })
            },
            ...(Array.isArray(sx) ? sx : [sx])
          ]}
          {...props}
        />
      );
    }

    return React.createElement(component ?? "span", {
      ref,
      role: label ? "img" : undefined,
      "aria-label": label,
      "aria-hidden": label ? undefined : true,
      "data-nt-tone": tone,
      "data-nt-size": size,
      className: cn(
        "nt-status-dot",
        `nt-status-dot--${size}`,
        `nt-status-dot--tone-${tone}`,
        pulse && "nt-status-dot--pulse",
        className
      ),
      ...props
    });
  }
);

StatusDot.displayName = "StatusDot";
