import type { ThemeVarsLike } from "../themeTypes.js";
import { BORDER_RADIUS, MOTION, reducedMotion } from "./tokens.js";

// The interaction states every list row and grid tile shares, so a hovered,
// selected or focused item reads the same in every browser, panel and grid.
// All helpers return plain style objects that spread into `sx`, `css()`, or a
// style rule without depending on MUI or Emotion.

/**
 * The 2px primary keyboard focus outline. Rows draw it inside their box
 * (`offset` -2) because scrolling lists clip anything outside. Tiles sit in a
 * grid gap and draw it outside (`offset` 2).
 */
export const focusRing = (theme?: ThemeVarsLike, offset = -2) => ({
  outline: `2px solid ${theme?.vars?.palette?.primary?.main ?? "var(--nt-color-primary)"}`,
  outlineOffset: offset
});

/**
 * A row in a list: transparent at rest, `action.hover` under the pointer,
 * `action.selected` when picked, with an inset focus ring.
 */
export const selectableRowStyles = (
  theme?: ThemeVarsLike,
  { selected = false }: { selected?: boolean } = {}
) => {
  const hoverBg =
    theme?.vars?.palette?.action?.hover ?? "var(--nt-color-action-hover)";
  const selectedBg =
    theme?.vars?.palette?.action?.selected ?? "var(--nt-color-action-selected)";
  return {
    borderRadius: BORDER_RADIUS.md,
    backgroundColor: selected ? selectedBg : "transparent",
    transition: MOTION.background,
    ...reducedMotion({ transition: MOTION.none }),
    "&:hover": {
      backgroundColor: selected ? selectedBg : hoverBg
    },
    "&:focus-visible": focusRing(theme)
  };
};

/** The selected state of {@link selectableRowStyles}, for a class rule. */
export const selectedRowStyles = (theme?: ThemeVarsLike) => {
  const selectedBg =
    theme?.vars?.palette?.action?.selected ?? "var(--nt-color-action-selected)";
  return {
    backgroundColor: selectedBg,
    "&:hover": { backgroundColor: selectedBg }
  };
};

type SelectableTileStyleObject = {
  borderRadius: string;
  border: string;
  boxShadow: string;
  transition: string;
  "@media (prefers-reduced-motion: reduce)": { transition: "none" };
  "&:focus-visible": { outline: string; outlineOffset: number };
  "&:hover"?: { backgroundColor: string };
};

/**
 * A tile in a grid: a 1px divider frame with `BORDER_RADIUS.md`. Picked, the
 * frame turns primary and a 1px ring doubles it, so the choice reads across a
 * grid of identical neighbours. Hover tints the tile; keyboard focus draws the
 * ring outside it.
 */
export const selectableTileStyles = (
  theme?: ThemeVarsLike,
  {
    selected = false,
    disabled = false
  }: { selected?: boolean; disabled?: boolean } = {}
): SelectableTileStyleObject => {
  const primary =
    theme?.vars?.palette?.primary?.main ?? "var(--nt-color-primary)";
  const divider = theme?.vars?.palette?.divider ?? "var(--nt-color-divider)";
  const hoverBg =
    theme?.vars?.palette?.action?.hover ?? "var(--nt-color-action-hover)";
  const styles: SelectableTileStyleObject = {
    borderRadius: BORDER_RADIUS.md,
    border: `1px solid ${selected ? primary : divider}`,
    boxShadow: selected ? `0 0 0 1px ${primary}` : "none",
    transition: `${MOTION.border}, ${MOTION.background}, ${MOTION.shadow}`,
    ...reducedMotion({ transition: MOTION.none }),
    "&:focus-visible": focusRing(theme, 2)
  };
  if (!disabled && !selected) {
    styles["&:hover"] = { backgroundColor: hoverBg };
  }
  return styles;
};

/** The selected state of {@link selectableTileStyles}, for a class rule. */
export const selectedTileStyles = (theme?: ThemeVarsLike) => {
  const primary =
    theme?.vars?.palette?.primary?.main ?? "var(--nt-color-primary)";
  return {
    borderColor: primary,
    boxShadow: `0 0 0 1px ${primary}`
  };
};
