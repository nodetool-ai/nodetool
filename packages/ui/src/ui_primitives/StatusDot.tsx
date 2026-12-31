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
import { cn } from "../editor_ui/editorUtils.js";
import type { BoxProps } from "./Box.js";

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

export const StatusDot = forwardRef<HTMLSpanElement, StatusDotProps>(
  (
    {
      tone = "neutral",
      size = "small",
      pulse = false,
      label,
      className,
      component,
      ...props
    },
    ref
  ) =>
    React.createElement(component ?? "span", {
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
    })
);

StatusDot.displayName = "StatusDot";
