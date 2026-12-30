/**
 * StatusPill
 *
 * The one status vocabulary the app's media surfaces speak: a mono pill in the
 * corner of a thumbnail or beside a name. Five tones — a finished render
 * (success green), a render in flight (`accent`, the caller's own colour), a
 * step still waiting (neutral), a warning, and a failure (error).
 */

import React, { memo, type ReactNode } from "react";
import { type CssVarStyle, joinClassNames } from "./Box.js";
import { hexToRgba } from "../utils/ColorUtils.js";
import { brighten, toHex } from "../utils/colorMath.js";

export type StatusPillTone =
  | "done"
  | "rendering"
  | "neutral"
  | "warning"
  | "failed";

export interface StatusPillThemeLike {
  vars?: {
    palette?: {
      success?: { main?: string; mainChannel?: string };
      primary?: { main?: string; light?: string; mainChannel?: string };
      error?: { main?: string; mainChannel?: string };
      warning?: { main?: string; mainChannel?: string };
      text?: { secondary?: string };
      divider?: string;
      action?: { hover?: string };
    };
  };
}

export interface StatusPillProps {
  tone: StatusPillTone;
  /**
   * The colour the `rendering` tone is drawn in — the surface's own, so a clip
   * render reads as the same violet as the card border around it. Ignored by
   * every other tone.
   */
  accent?: string;
  children: ReactNode;
  className?: string;
  style?: React.CSSProperties;
  "data-testid"?: string;
}

/** Text, border and background for a tone. Theme tones come from CSS vars, so they follow the colour scheme. */
export const statusPillColors = (
  tone: StatusPillTone,
  theme?: StatusPillThemeLike,
  accent?: string
): { color: string; border: string; background: string; lightColor?: string } => {
  const palette = theme?.vars?.palette;
  const tinted = (channel: string, main: string) => ({
    color: main,
    border: `rgb(${channel} / 0.5)`,
    background: `rgb(${channel} / 0.12)`
  });
  switch (tone) {
    case "done":
      return tinted(
        palette?.success?.mainChannel ?? "var(--nt-color-success-channel)",
        palette?.success?.main ?? "var(--nt-color-success)"
      );
    case "rendering":
      if (accent) {
        return {
          color: toHex(brighten(accent, 1.4)),
          lightColor: accent,
          border: accent,
          background: hexToRgba(accent, 0.16)
        };
      }
      return {
        color: palette?.primary?.light ?? "var(--nt-color-primary-light)",
        lightColor: palette?.primary?.main ?? "var(--nt-color-primary)",
        border: palette?.primary?.main ?? "var(--nt-color-primary)",
        background: `rgb(${palette?.primary?.mainChannel ?? "var(--nt-color-primary-channel)"} / 0.16)`
      };
    case "failed":
      return tinted(
        palette?.error?.mainChannel ?? "var(--nt-color-error-channel)",
        palette?.error?.main ?? "var(--nt-color-error)"
      );
    case "warning":
      return tinted(
        palette?.warning?.mainChannel ?? "var(--nt-color-warning-channel)",
        palette?.warning?.main ?? "var(--nt-color-warning)"
      );
    default:
      return {
        color: palette?.text?.secondary ?? "var(--nt-color-text-secondary)",
        border: palette?.divider ?? "var(--nt-color-divider)",
        background: palette?.action?.hover ?? "var(--nt-color-hover)"
      };
  }
};

const StatusPillInner = ({
  tone,
  accent,
  children,
  className,
  style,
  "data-testid": testId
}: StatusPillProps) => {
  const hasCustomAccent = tone === "rendering" && Boolean(accent);
  const customStyle: React.CSSProperties | undefined =
    hasCustomAccent && accent
      ? ({
          "--nt-status-pill-color": toHex(brighten(accent, 1.4)),
          "--nt-status-pill-light-color": accent,
          "--nt-status-pill-border": accent,
          "--nt-status-pill-bg": hexToRgba(accent, 0.16),
          ...style
        } as CssVarStyle)
      : style;

  return (
    <span
      className={joinClassNames(
        "nt-status-pill",
        `nt-status-pill--${tone}`,
        hasCustomAccent && "nt-status-pill--custom-accent",
        className
      )}
      data-testid={testId}
      data-tone={tone}
      style={customStyle}
    >
      {children}
    </span>
  );
};

export const StatusPill = memo(StatusPillInner);
StatusPill.displayName = "StatusPill";
