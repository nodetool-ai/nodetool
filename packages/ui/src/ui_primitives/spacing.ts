/**
 * Spacing System — Single Source of Truth
 *
 * STRICT RULE: All spacing (padding, margin, gap) — on BOTH axes (vertical and
 * horizontal) — must use one of the canonical steps below. There are no other
 * allowed values. Outliers must be snapped to the nearest canonical step.
 *
 * The scale is a 4px base grid (1 unit = 4px) with a single 2px micro-step for
 * dense controls.
 */

import type { SpacingTheme } from "../themeTypes.js";
import { TOKEN_SPACING_PX } from "../tokenSource.js";
import { isNumber } from "../utils/typePredicates.js";

/**
 * Canonical spacing scale in theme units (1 unit = 4px).
 * These nine steps are the ONLY allowed spacing values.
 */
export const SPACING = {
  /** 0px — flush */
  none: 0,
  /** 2px — micro gaps in dense controls */
  micro: 0.5,
  /** 4px — tight stacking */
  xs: 1,
  /** 6px — compact control padding */
  sm: 1.5,
  /** 8px — default gap / padding */
  md: 2,
  /** 12px — grouped sections */
  lg: 3,
  /** 16px — panel padding */
  xl: 4,
  /** 24px — large section separation */
  xxl: 6,
  /** 32px — page-level rhythm */
  xxxl: 8,

  // --- Legacy aliases (snapped to a canonical step) ---
  /** @deprecated use `micro` */
  xxs: 0.5,
  /** @deprecated use `lg` (10px → 12px) */
  ml: 3,
  /** @deprecated use `xxl` */
  huge: 6
} as const;

/** Pixel value of each canonical step (matches spacing(units)). */
export const SPACING_PX = TOKEN_SPACING_PX;

/**
 * Gap values for flex/grid layouts. Same scale, same axes.
 */
export const GAP = {
  none: SPACING.none,
  micro: SPACING.micro, // 2px
  tight: SPACING.xs, // 4px
  compact: SPACING.sm, // 6px
  normal: SPACING.md, // 8px
  comfortable: SPACING.lg, // 12px
  spacious: SPACING.xl // 16px
} as const;

/**
 * Padding values for containers. Same scale, same axes.
 */
export const PADDING = {
  none: SPACING.none,
  micro: SPACING.micro, // 2px
  compact: SPACING.sm, // 6px
  normal: SPACING.md, // 8px
  comfortable: SPACING.lg, // 12px
  spacious: SPACING.xl, // 16px
  section: SPACING.xxl // 24px
} as const;

/**
 * Margin values. Same scale, same axes.
 */
export const MARGIN = {
  none: SPACING.none,
  micro: SPACING.micro, // 2px
  tight: SPACING.xs, // 4px
  compact: SPACING.sm, // 6px
  normal: SPACING.md, // 8px
  comfortable: SPACING.lg, // 12px
  spacious: SPACING.xl, // 16px
  section: SPACING.xxl // 24px
} as const;

/**
 * The canonical steps as raw theme-unit numbers, for runtime snapping/validation.
 */
export const SPACING_STEPS = [0, 0.5, 1, 1.5, 2, 3, 4, 6, 8] as const;

/** One of the canonical steps, as a theme-unit number. */
export type SpacingStep = (typeof SPACING_STEPS)[number];

/**
 * Snap an arbitrary theme-unit value to the nearest canonical step.
 * Use when migrating a legacy literal you cannot hand-classify.
 */
export const snapSpacing = (units: number): SpacingStep => {
  return SPACING_STEPS.reduce<SpacingStep>((best, step) => {
    const d = Math.abs(step - units);
    const bd = Math.abs(best - units);
    // Nearest step; ties round up toward the larger step.
    return d < bd || (d === bd && step > best) ? step : best;
  }, SPACING_STEPS[0]);
};

/**
 * Helper function to get spacing value in pixels.
 * @param units - Spacing units (1 = 4px)
 * @returns Spacing value in pixels
 */
export const getSpacingPx = (units: number): string => {
  return `${units * 4}px`;
};

/**
 * Helper function to create consistent padding strings.
 * @param theme - Theme object providing a `spacing(units)` helper
 * @param values - Spacing values (top, right, bottom, left) or single value
 * @returns CSS padding string
 */
export const createPadding = (
  theme: SpacingTheme,
  ...values: number[]
): string => {
  return values.map((v) => theme.spacing(v)).join(" ");
};

/**
 * Type-safe spacing value type.
 */
export type SpacingValue = number | keyof typeof SPACING;

/**
 * Helper to resolve spacing value to number.
 */
export const resolveSpacing = (value: SpacingValue): number => {
  if (isNumber(value)) {
    return value;
  }
  return SPACING[value];
};

/** Structural spacing theme type (framework-free). */
export type Theme = SpacingTheme;
