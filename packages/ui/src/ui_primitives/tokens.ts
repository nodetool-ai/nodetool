/**
 * Design Tokens
 *
 * Single source of truth for motion timing, z-index layers, border radii,
 * and scrollbar styling. Use these instead of magic numbers or literal strings.
 */

import type { ThemeVarsLike } from "../themeTypes.js";
import {
  TOKEN_CONTROL,
  TOKEN_FONT_WEIGHTS,
  TOKEN_ICON_SIZE,
  TOKEN_MOTION,
  TOKEN_SHADOW_GEOMETRIES,
  TOKEN_SHADOW_OPACITIES,
  TOKEN_Z_INDEX
} from "../tokenSource.js";

/**
 * Typography System — Single Source of Truth
 *
 * STRICT RULE: Each font class (sans, mono) exposes EXACTLY FOUR
 * size+weight combinations. No other combination may appear anywhere in the
 * app. Pick the role whose intent matches; never invent a new size or weight.
 *
 * Every size resolves to a theme CSS variable (`--fontSize*`, driven by
 * `--nt-font-size-*` in `tokens.css`). Never hardcode a px font size.
 *
 * Allowed sizes:  --fontSizeBig 18 · --fontSizeNormal 15 · --fontSizeSmall 13 · --fontSizeSmaller 11
 * Allowed weights: 400 (normal) · 500 (medium) · 600 (semibold)
 */
export const FONT_WEIGHT = TOKEN_FONT_WEIGHTS;

/** The four sanctioned sans (Inter) sizes, as theme CSS variables. */
export const FONT_SIZE_SANS = {
  title: "var(--fontSizeBig)", // 18px
  body: "var(--fontSizeNormal)", // 15px
  label: "var(--fontSizeSmall)", // 13px
  caption: "var(--fontSizeSmaller)" // 11px
} as const;

/** The mono (JetBrains Mono) sizes, as theme CSS variables. */
export const FONT_SIZE_MONO = {
  code: "var(--fontSizeSmall)", // 13px
  strong: "var(--fontSizeSmall)", // 13px
  label: "var(--fontSizeSmall)", // 13px
  caption: "var(--fontSizeSmaller)" // 11px
} as const;

type TypeStyle = {
  fontSize: string;
  fontWeight: number;
  fontFamily: string;
  lineHeight: number;
};

/**
 * The eight — and only eight — text styles. Spread one of these into a style
 * object instead of writing raw `fontSize` / `fontWeight`.
 */
export const TYPOGRAPHY = {
  sans: {
    title: {
      fontSize: FONT_SIZE_SANS.title,
      fontWeight: FONT_WEIGHT.semibold,
      fontFamily: "var(--fontFamily1)",
      lineHeight: 1.3
    },
    body: {
      fontSize: FONT_SIZE_SANS.body,
      fontWeight: FONT_WEIGHT.normal,
      fontFamily: "var(--fontFamily1)",
      lineHeight: 1.45
    },
    label: {
      fontSize: FONT_SIZE_SANS.label,
      fontWeight: FONT_WEIGHT.medium,
      fontFamily: "var(--fontFamily1)",
      lineHeight: 1.35
    },
    caption: {
      fontSize: FONT_SIZE_SANS.caption,
      fontWeight: FONT_WEIGHT.normal,
      fontFamily: "var(--fontFamily1)",
      lineHeight: 1.4
    }
  },
  mono: {
    code: {
      fontSize: FONT_SIZE_MONO.code,
      fontWeight: FONT_WEIGHT.normal,
      fontFamily: "var(--fontFamily2)",
      lineHeight: 1.5
    },
    strong: {
      fontSize: FONT_SIZE_MONO.strong,
      fontWeight: FONT_WEIGHT.semibold,
      fontFamily: "var(--fontFamily2)",
      lineHeight: 1.5
    },
    label: {
      fontSize: FONT_SIZE_MONO.label,
      fontWeight: FONT_WEIGHT.medium,
      fontFamily: "var(--fontFamily2)",
      lineHeight: 1.35
    },
    caption: {
      fontSize: FONT_SIZE_MONO.caption,
      fontWeight: FONT_WEIGHT.normal,
      fontFamily: "var(--fontFamily2)",
      lineHeight: 1.4
    }
  }
} satisfies Record<"sans" | "mono", Record<string, TypeStyle>>;

/**
 * Group label inside a panel ("TRANSFORM", "MATERIAL", "I/O"): caption type,
 * uppercase, slightly tracked. Pair it with `text.secondary`.
 */
export const EYEBROW = {
  ...TYPOGRAPHY.sans.caption,
  textTransform: "uppercase" as const,
  letterSpacing: "0.06em"
} as const;

/**
 * Motion / transition timing constants.
 * Always pair transitions with a `prefers-reduced-motion` override via
 * `reducedMotion()`.
 */
export const MOTION = {
  /** 120ms — hover micro-interactions, icon state changes */
  fast: `${TOKEN_MOTION.fast} ${TOKEN_MOTION.easing}`,
  /** 200ms — standard UI transitions (color, border, opacity) */
  normal: `${TOKEN_MOTION.normal} ${TOKEN_MOTION.easing}`,
  /** 350ms — panel open/close, drawer animations */
  slow: `${TOKEN_MOTION.slow} ${TOKEN_MOTION.easing}`,

  // Named property shorthands — compose multiple via template literals
  border: `border-color ${TOKEN_MOTION.normal} ${TOKEN_MOTION.easing}`,
  opacity: `opacity ${TOKEN_MOTION.medium} ${TOKEN_MOTION.easing}`,
  transform: `transform ${TOKEN_MOTION.fast} ${TOKEN_MOTION.easing}`,
  shadow: `box-shadow ${TOKEN_MOTION.normal} ${TOKEN_MOTION.easing}`,
  background: `background-color ${TOKEN_MOTION.medium} ${TOKEN_MOTION.easing}`,
  all: `all ${TOKEN_MOTION.normal} ${TOKEN_MOTION.easing}`,

  // Keyframe loop tiers — duration + easing for infinite @keyframes animations.
  /** 1s linear — continuous rotation (loading spinners) */
  spin: `${TOKEN_MOTION.spin} ${TOKEN_MOTION.easingLinear}`,
  /** 2s ease-in-out — breathing / pulsing status indicators */
  pulse: `${TOKEN_MOTION.pulse} ${TOKEN_MOTION.easingPulse}`,

  /** Disables a transition entirely. Use in prefers-reduced-motion overrides. */
  none: "none"
} as const;

/**
 * Wraps style overrides in a `@media (prefers-reduced-motion: reduce)` block.
 */
export const reducedMotion = <T extends Record<string, unknown>>(
  overrides: T
): { "@media (prefers-reduced-motion: reduce)": T } => ({
  "@media (prefers-reduced-motion: reduce)": overrides
});

/**
 * Framework-free entry type for array-normalizing style objects/callbacks.
 */
export type SxEntry<TTheme = unknown> =
  | boolean
  | Record<string, unknown>
  | ((theme: TTheme) => Record<string, unknown>);

/**
 * Normalizes a single style entry or array of entries to a flat array.
 */
export const sxEntries = <TTheme = unknown>(
  sx: SxEntry<TTheme> | readonly SxEntry<TTheme>[] | undefined | null
): SxEntry<TTheme>[] => {
  if (sx == null) {
    return [];
  }
  return Array.isArray(sx) ? [...sx] : [sx as SxEntry<TTheme>];
};

/**
 * Z-index scale.
 * Use these instead of bare numbers to keep stacking order explicit.
 */
export const Z_INDEX = TOKEN_Z_INDEX;

/**
 * Border radius constants mapping to theme CSS custom properties.
 */
export const BORDER_RADIUS = {
  xs: "var(--rounded-xs)",
  sm: "var(--rounded-sm)",
  md: "var(--rounded-md)",
  lg: "var(--rounded-lg)",
  xl: "var(--rounded-xl)",
  xxl: "var(--rounded-xxl)",
  circle: "var(--rounded-circle)",
  /** Full pill shape — for tags, chips, and compact buttons */
  pill: "var(--rounded-pill)"
} as const;

/**
 * Control-chrome tokens: the five control heights, the two horizontal
 * paddings, and the single field radius.
 */
export const CONTROL = {
  /** px, all on the 4px grid */
  height: TOKEN_CONTROL.height,
  /** horizontal padding inside controls, px, on-grid */
  paddingX: TOKEN_CONTROL.paddingX,
  /** the single field/control radius (6px — matches buttons and editor controls) */
  radius: BORDER_RADIUS.md
} as const;

/**
 * Icon glyph sizes, px.
 */
export const ICON_SIZE = TOKEN_ICON_SIZE;

/**
 * A shadow color at `alpha` (the dark-scheme opacity), scaled by the palette's
 * `c_shadow_alpha` (or `--nt-shadow-alpha`) so the light scheme gets a softer
 * shade. Never use a scrim (`c_scrim*`) as a shadow color.
 */
export const shadowColor = (
  theme: ThemeVarsLike | undefined,
  alpha: number
): string => {
  const black = theme?.vars?.palette?.common?.blackChannel ?? "0 0 0";
  const strength = theme?.vars?.palette?.c_shadow_alpha;
  return strength
    ? `rgba(${black} / calc(${alpha} * ${strength}))`
    : `rgba(${black} / ${alpha})`;
};

/**
 * Elevation scale. Opacities are scaled by the palette's `c_shadow_alpha`.
 */
export const SHADOW = (theme?: ThemeVarsLike) => {
  const shade = (alpha: number) => shadowColor(theme, alpha);
  return {
    ambient: `${TOKEN_SHADOW_GEOMETRIES.ambient} ${shade(TOKEN_SHADOW_OPACITIES.ambient)}`,
    sm: `${TOKEN_SHADOW_GEOMETRIES.sm} ${shade(TOKEN_SHADOW_OPACITIES.sm)}`,
    md: `${TOKEN_SHADOW_GEOMETRIES.md} ${shade(TOKEN_SHADOW_OPACITIES.md)}`,
    lg: `${TOKEN_SHADOW_GEOMETRIES.lg} ${shade(TOKEN_SHADOW_OPACITIES.lg)}`,
    xl: `${TOKEN_SHADOW_GEOMETRIES.xl} ${shade(TOKEN_SHADOW_OPACITIES.xl)}`,
    panelLeft: `${TOKEN_SHADOW_GEOMETRIES.panelLeft} ${shade(TOKEN_SHADOW_OPACITIES.panelLeft)}`,
    panelRight: `${TOKEN_SHADOW_GEOMETRIES.panelRight} ${shade(TOKEN_SHADOW_OPACITIES.panelRight)}`
  } as const;
};

/**
 * Standard themed thin scrollbar styles.
 */
export const thinScrollbarStyles = (theme?: ThemeVarsLike) => ({
  "&::-webkit-scrollbar": { width: "6px" },
  "&::-webkit-scrollbar-track": { background: "transparent" },
  "&::-webkit-scrollbar-thumb": {
    backgroundColor:
      theme?.vars?.palette?.action?.disabledBackground ??
      "var(--nt-color-action-disabled-bg)",
    borderRadius: BORDER_RADIUS.lg
  },
  "&::-webkit-scrollbar-thumb:hover": {
    backgroundColor:
      theme?.vars?.palette?.action?.disabled ??
      "var(--nt-color-action-disabled)"
  }
});

/**
 * Standard themed scrollbar styles using scroll palette tokens.
 */
export const scrollbarStyles = (theme?: ThemeVarsLike) => {
  const thumb =
    theme?.vars?.palette?.c_scroll_thumb ??
    theme?.vars?.palette?.grey?.[600] ??
    "var(--nt-color-scroll-thumb)";
  const bg = theme?.vars?.palette?.c_scroll_bg ?? "transparent";
  const hover =
    theme?.vars?.palette?.c_scroll_hover ??
    theme?.vars?.palette?.grey?.[500] ??
    "var(--nt-color-scroll-hover)";
  return {
    scrollbarWidth: "thin" as const,
    scrollbarColor: `${thumb} ${bg}`,
    "&::-webkit-scrollbar": { width: 10 },
    "&::-webkit-scrollbar-track": {
      background: bg
    },
    "&::-webkit-scrollbar-thumb": {
      backgroundColor: thumb,
      borderRadius: 10,
      border: `2px solid ${bg}`
    },
    "&::-webkit-scrollbar-thumb:hover": {
      backgroundColor: hover
    }
  };
};

/** Width of the assistant beside Studio document editors, in pixels. */
export const STUDIO_ASSISTANT_WIDTH = 320;
