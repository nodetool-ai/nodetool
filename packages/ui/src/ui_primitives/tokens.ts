/**
 * Design Tokens
 *
 * Single source of truth for motion timing, z-index layers, border radii,
 * and scrollbar styling. Use these instead of magic numbers or literal strings.
 */

import { Theme } from "@mui/material/styles";
import type { SxProps } from "@mui/material/styles";
import type { SystemStyleObject } from "@mui/system";
import type { CSSObject } from "@emotion/react";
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
 * Every size resolves to a theme CSS variable (`--fontSize*`, defined once in
 * ThemeNodetool). Never hardcode a px font size — drive it off these vars.
 *
 * Allowed sizes:  --fontSizeBig 18 · --fontSizeNormal 15 · --fontSizeSmall 13 · --fontSizeSmaller 11
 * Allowed weights: 400 (normal) · 500 (medium) · 600 (semibold)
 *
 * SANS (Inter — `fontFamily1`)            MONO (JetBrains Mono — `fontFamily2`)
 *   title   18px / 600  headings, titles    code     13px / 400  code, values
 *   body    15px / 400  default body text    strong   13px / 600  emphasized mono
 *   label   13px / 500  labels, buttons      label    13px / 500  mono keys/labels
 *   caption 11px / 400  hints, metadata      caption  11px / 400  small mono / hints
 *
 * Headings collapse onto these roles (h1–h3 → title, h4–h6 → label). Anything
 * larger than `title` or smaller than `caption` must snap to those bounds.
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
 * The eight — and only eight — text styles. Spread one of these into an `sx`
 * prop or `css()` block instead of writing raw `fontSize` / `fontWeight`.
 *
 * @example
 * <Box sx={{ ...TYPOGRAPHY.sans.label }}>Channels</Box>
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
 * uppercase, slightly tracked. Pair it with `text.secondary`. `SectionHeader
 * size="small"` and `InspectorSectionTitle` render it.
 */
export const EYEBROW = {
  ...TYPOGRAPHY.sans.caption,
  textTransform: "uppercase",
  letterSpacing: "0.06em"
} as const;

/**
 * Motion / transition timing constants.
 *
 * Always pair transitions with a `prefers-reduced-motion` override.
 * Use the `reducedMotion()` helper to add the override in one step:
 *
 * @example
 * transition: MOTION.all
 * transition: `${MOTION.border}, ${MOTION.shadow}`
 *
 * // With accessibility override:
 * css({ transition: MOTION.all, ...reducedMotion({ transition: MOTION.none }) })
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
  none: "none",
} as const;

/**
 * Returns an Emotion-compatible `@media (prefers-reduced-motion: reduce)`
 * block with the given style overrides. Spread into any css() or sx block
 * that uses MOTION tokens.
 *
 * WCAG 2.3.3 requires nonessential animations to be suppressible.
 * Any component that transitions layout, opacity, or transform must call this.
 *
 * @example
 * css({
 *   transition: MOTION.all,
 *   ...reducedMotion({ transition: MOTION.none }),
 * })
 *
 * // Suppress a keyframe animation entirely:
 * css({
 *   animation: `${spin} 1s linear infinite`,
 *   ...reducedMotion({ animation: "none", opacity: 0.6 }),
 * })
 */
export const reducedMotion = (overrides: CSSObject): CSSObject => ({
  "@media (prefers-reduced-motion: reduce)": overrides,
});

/**
 * One entry of the array form of `SxProps`: a style object, a theme callback,
 * or a `false`/`true` slot MUI skips.
 */
export type SxEntry =
  | boolean
  | SystemStyleObject<Theme>
  | ((theme: Theme) => SystemStyleObject<Theme>);

const isSxEntryArray = (sx: SxProps<Theme>): sx is readonly SxEntry[] =>
  Array.isArray(sx);

/**
 * Normalizes any `SxProps` form to the array form MUI flattens.
 *
 * A primitive that wants its own defaults *underneath* a caller's `sx` cannot
 * spread it: spreading drops the callback form and turns the array form into
 * indexed keys. Concatenating entries works for all three.
 */
export const sxEntries = (sx: SxProps<Theme> | undefined): SxEntry[] => {
  if (sx === undefined) {
    return [];
  }
  return isSxEntryArray(sx) ? [...sx] : [sx];
};

/**
 * Z-index scale.
 * Use these instead of bare numbers to keep stacking order explicit.
 */
export const Z_INDEX = TOKEN_Z_INDEX;

/**
 * Border radius constants mapping to theme CSS custom properties.
 * Use instead of raw var() strings or magic numbers.
 *
 * @example
 * borderRadius: BORDER_RADIUS.lg
 * borderRadius: BORDER_RADIUS.pill  // tags, chips, compact buttons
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
  pill: "var(--rounded-pill)",
} as const;

/**
 * Control-chrome tokens: the five control heights, the two horizontal
 * paddings, and the single field radius. Every interactive control in
 * ui_primitives/ and editor_ui/ derives its box from these — never invent
 * a control height or field radius outside this object.
 *
 * Height roles:
 *   xs 24  toolbar-density buttons (EditorButton compact)
 *   sm 28  node-canvas controls, EditorButton normal
 *   md 32  inspector controls
 *   lg 36  default form controls (TextInput, SelectField, SearchInput)
 *   xl 44  touch targets (MobileBottomSheet actions, TagInput)
 *
 * `theme.editor.heightNode` / `heightInspector` / `controlRadius` derive
 * from these in ThemeNodetool — the two scales cannot drift.
 */
export const CONTROL = {
  /** px, all on the 4px grid */
  height: TOKEN_CONTROL.height,
  /** horizontal padding inside controls, px, on-grid */
  paddingX: TOKEN_CONTROL.paddingX,
  /** the single field/control radius (6px — matches buttons and editor controls) */
  radius: BORDER_RADIUS.md,
} as const;

/**
 * Icon glyph sizes, px. Every icon that is not sized by its container (a
 * button's `startIcon`, a menu row) takes one of these, or the MUI
 * `fontSize="small" | "medium" | "inherit"` keywords. Never hand-set a number.
 *
 *   xs 14  beside caption text, in chips and dense rows
 *   sm 16  default in toolbars, lists and inline with label text
 *   md 18  inline with body or title text
 *   lg 20  standalone status icons and section headers
 *
 * @example
 * <InfoOutlinedIcon sx={{ fontSize: ICON_SIZE.sm }} />
 */
export const ICON_SIZE = TOKEN_ICON_SIZE;

/**
 * A shadow color at `alpha` (the dark-scheme opacity), scaled by the palette's
 * `c_shadow_alpha` so the light scheme gets a softer shade. Use it for a
 * custom shadow geometry that no `SHADOW` level fits. Never use a scrim
 * (`c_scrim*`) as a shadow color: scrims stay dark in both schemes.
 *
 * @example
 * boxShadow: `0 8px 24px ${shadowColor(theme, 0.6)}`
 */
export const shadowColor = (theme: Theme, alpha: number): string => {
  const black = theme.vars.palette.common.blackChannel ?? "0 0 0";
  const strength = theme.vars.palette.c_shadow_alpha;
  return strength
    ? `rgba(${black} / calc(${alpha} * ${strength}))`
    : `rgba(${black} / ${alpha})`;
};

/**
 * Elevation scale. Every drop shadow in the app comes from here — never write
 * a literal `boxShadow: "0 8px 32px rgba(0, 0, 0, 0.3)"`, which hardcodes both
 * a depth and a color.
 *
 * The scale is a helper, not a const map, because the shadow color must come
 * from the palette (`common.blackChannel`) rather than an `rgba(0, 0, 0, …)`
 * literal. Opacities are scaled by the palette's `c_shadow_alpha`, so the
 * light scheme gets softer shadows than the dark one from the same scale.
 *
 * Levels:
 *   ambient     no offset — the halo under slider thumbs and small round controls
 *   sm          resting lift — chips, badges, small buttons sitting on a surface
 *   md          hover lift and small popovers
 *   lg          dropdowns, menus, floating panels, dialogs
 *   xl          modals and full-screen overlays
 *   panelLeft   the left panel's right edge
 *   panelRight  the right panel's left edge
 *
 * @example
 * boxShadow: SHADOW(theme).lg
 */
export const SHADOW = (theme: Theme) => {
  const shade = (alpha: number) => shadowColor(theme, alpha);
  return {
    ambient: `${TOKEN_SHADOW_GEOMETRIES.ambient} ${shade(TOKEN_SHADOW_OPACITIES.ambient)}`,
    sm: `${TOKEN_SHADOW_GEOMETRIES.sm} ${shade(TOKEN_SHADOW_OPACITIES.sm)}`,
    md: `${TOKEN_SHADOW_GEOMETRIES.md} ${shade(TOKEN_SHADOW_OPACITIES.md)}`,
    lg: `${TOKEN_SHADOW_GEOMETRIES.lg} ${shade(TOKEN_SHADOW_OPACITIES.lg)}`,
    xl: `${TOKEN_SHADOW_GEOMETRIES.xl} ${shade(TOKEN_SHADOW_OPACITIES.xl)}`,
    panelLeft: `${TOKEN_SHADOW_GEOMETRIES.panelLeft} ${shade(TOKEN_SHADOW_OPACITIES.panelLeft)}`,
    panelRight: `${TOKEN_SHADOW_GEOMETRIES.panelRight} ${shade(TOKEN_SHADOW_OPACITIES.panelRight)}`,
  } as const;
};

/**
 * Standard themed scrollbar styles using the palette's custom scroll colors.
 * Spread into Emotion css() blocks wherever you need consistent scrollbars.
 *
 * @example
 * css({ overflowY: "auto", ...scrollbarStyles(theme) })
 */
export const thinScrollbarStyles = (theme: Theme) => ({
  "&::-webkit-scrollbar": { width: "6px" },
  "&::-webkit-scrollbar-track": { background: "transparent" },
  "&::-webkit-scrollbar-thumb": {
    backgroundColor: theme.vars.palette.action.disabledBackground,
    borderRadius: BORDER_RADIUS.lg,
  },
  "&::-webkit-scrollbar-thumb:hover": {
    backgroundColor: theme.vars.palette.action.disabled,
  },
});

/**
 * Standard themed scrollbar styles using the palette's custom scroll colors.
 * Spread into Emotion css() blocks wherever you need consistent scrollbars.
 *
 * @example
 * css({ overflowY: "auto", ...scrollbarStyles(theme) })
 */
export const scrollbarStyles = (theme: Theme) => ({
  scrollbarWidth: "thin" as const,
  scrollbarColor: `${theme.vars.palette.c_scroll_thumb ?? theme.vars.palette.grey[600]} ${theme.vars.palette.c_scroll_bg ?? "transparent"}`,
  "&::-webkit-scrollbar": { width: 10 },
  "&::-webkit-scrollbar-track": {
    background: theme.vars.palette.c_scroll_bg ?? "transparent",
  },
  "&::-webkit-scrollbar-thumb": {
    backgroundColor:
      theme.vars.palette.c_scroll_thumb ?? theme.vars.palette.grey[600],
    borderRadius: 10,
    border: `2px solid ${theme.vars.palette.c_scroll_bg ?? "transparent"}`,
  },
  "&::-webkit-scrollbar-thumb:hover": {
    backgroundColor:
      theme.vars.palette.c_scroll_hover ?? theme.vars.palette.grey[500],
  },
});

/** Width of the assistant beside Studio document editors, in pixels. */
export const STUDIO_ASSISTANT_WIDTH = 320;
