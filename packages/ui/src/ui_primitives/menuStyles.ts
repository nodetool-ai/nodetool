import type { ThemeVarsLike } from "../themeTypes.js";
import {
  BORDER_RADIUS,
  CONTROL,
  EYEBROW,
  ICON_SIZE,
  MOTION,
  SHADOW,
  TYPOGRAPHY,
  reducedMotion
} from "./tokens.js";
import { SPACING, getSpacingPx } from "./spacing.js";

// One look for every floating menu: context menus, dropdown menus, the list
// under a select, and popover menus.

/** Default minimum menu width, px. */
export const MENU_MIN_WIDTH = 180;

/** Icon size inside a menu row, px. */
export const MENU_ICON_SIZE = ICON_SIZE.sm;

/**
 * The menu surface: overlay paper, a 1px divider frame, `BORDER_RADIUS.lg`
 * and the `lg` elevation.
 */
export const menuPaperStyles = (theme?: ThemeVarsLike) => ({
  backgroundColor:
    theme?.vars?.palette?.Paper?.overlay ?? "var(--nt-color-surface-overlay)",
  backgroundImage: "none",
  border: `1px solid ${theme?.vars?.palette?.divider ?? "var(--nt-color-divider)"}`,
  borderRadius: BORDER_RADIUS.lg,
  boxShadow: theme?.vars?.palette ? SHADOW(theme).lg : "var(--nt-shadow-lg)",
  // A right-click menu focuses its surface or list until a row is reached.
  // The focused row shows the keyboard position, so neither draws a ring.
  "&:focus, &:focus-visible, & .MuiList-root:focus-visible": {
    outline: "none"
  }
});

/**
 * A group title inside a menu ("RECENT", "PROVIDERS"): `EYEBROW` in
 * `text.secondary`, on the same left edge as the item labels.
 */
export const menuGroupHeaderStyles = (theme?: ThemeVarsLike) => ({
  ...EYEBROW,
  color:
    theme?.vars?.palette?.text?.secondary ?? "var(--nt-color-text-secondary)",
  backgroundColor:
    theme?.vars?.palette?.Paper?.overlay ?? "var(--nt-color-surface-overlay)",
  lineHeight: `${CONTROL.height.xs}px`,
  padding: `0 ${getSpacingPx(SPACING.lg)}`
});

/** The list inside the surface: 4px above and below the first and last row. */
export const menuListStyles = (theme?: ThemeVarsLike) => ({
  padding: `${getSpacingPx(SPACING.xs)} 0`,
  "& .MuiDivider-root": {
    margin: `${getSpacingPx(SPACING.xs)} 0`,
    borderColor: theme?.vars?.palette?.divider ?? "var(--nt-color-divider)"
  },
  "& .MuiListSubheader-root": menuGroupHeaderStyles(theme)
});

/**
 * A menu row: 13px label text, 28px tall, inset 4px from the surface edge
 * with `BORDER_RADIUS.sm`. Hover and keyboard focus use `action.hover`, a
 * picked option `action.selected`. Icons sit 8px before the label in
 * `text.secondary`.
 */
export const menuItemStyles = (theme?: ThemeVarsLike) => ({
  ...TYPOGRAPHY.sans.label,
  color: theme?.vars?.palette?.text?.primary ?? "var(--nt-color-text)",
  minHeight: CONTROL.height.sm,
  // A finger needs a 44px row. Mouse menus stay compact.
  "@media (pointer: coarse)": {
    minHeight: CONTROL.height.xl
  },
  margin: `0 ${getSpacingPx(SPACING.xs)}`,
  padding: `${getSpacingPx(SPACING.xs)} ${getSpacingPx(SPACING.md)}`,
  gap: getSpacingPx(SPACING.md),
  borderRadius: BORDER_RADIUS.sm,
  transition: MOTION.background,
  ...reducedMotion({ transition: MOTION.none }),
  "&:hover, &.Mui-focusVisible": {
    backgroundColor:
      theme?.vars?.palette?.action?.hover ?? "var(--nt-color-action-hover)"
  },
  "&.Mui-selected, &.Mui-selected:hover, &.Mui-selected.Mui-focusVisible": {
    backgroundColor:
      theme?.vars?.palette?.action?.selected ??
      "var(--nt-color-action-selected)"
  },
  "& .MuiListItemIcon-root": {
    minWidth: 0,
    color:
      theme?.vars?.palette?.text?.secondary ?? "var(--nt-color-text-secondary)",
    "--nt-icon-size": `${MENU_ICON_SIZE}px`
  },
  "& .MuiListItemIcon-root .MuiSvgIcon-root, & .MuiListItemIcon-root .nt-icon": {
    fontSize: MENU_ICON_SIZE
  },
  "& .MuiListItemText-root": {
    margin: 0
  },
  "& .MuiListItemText-primary": {
    ...TYPOGRAPHY.sans.label
  },
  "& .MuiListItemText-secondary": {
    ...TYPOGRAPHY.sans.caption,
    whiteSpace: "normal" as const,
    overflowWrap: "anywhere" as const,
    color:
      theme?.vars?.palette?.text?.secondary ?? "var(--nt-color-text-secondary)"
  }
});

/** A destructive row (delete, remove): `error.main` text and icon. */
export const menuItemDestructiveStyles = (theme?: ThemeVarsLike) => {
  const errorColor =
    theme?.vars?.palette?.error?.main ?? "var(--nt-color-error)";
  return {
    color: errorColor,
    "& .MuiListItemIcon-root": {
      color: errorColor
    }
  };
};

/** The keyboard shortcut at the end of a row: mono caption, `text.secondary`. */
export const menuShortcutStyles = (theme?: ThemeVarsLike) => ({
  ...TYPOGRAPHY.mono.caption,
  color:
    theme?.vars?.palette?.text?.secondary ?? "var(--nt-color-text-secondary)",
  marginLeft: "auto",
  paddingLeft: getSpacingPx(SPACING.lg)
});
