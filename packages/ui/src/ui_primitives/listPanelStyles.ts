import type { ThemeVarsLike } from "../themeTypes.js";
import { BORDER_RADIUS, EYEBROW, TYPOGRAPHY } from "./tokens.js";
import { selectableRowStyles, selectedRowStyles } from "./selectionStyles.js";
import { SPACING, getSpacingPx } from "./spacing.js";

// Sidebar document list panels. Apply to the panel root, then use the class
// names below on the children.
export const listPanelStyles = (theme?: ThemeVarsLike) => {
  const space = (units: number) =>
    theme?.spacing ? theme.spacing(units) : getSpacingPx(units);
  const textPrimary =
    theme?.vars?.palette?.text?.primary ?? "var(--nt-color-text)";
  const textSecondary =
    theme?.vars?.palette?.text?.secondary ?? "var(--nt-color-text-secondary)";
  const primaryMain =
    theme?.vars?.palette?.primary?.main ?? "var(--nt-color-primary)";
  const roundedSm = theme?.rounded?.sm ?? BORDER_RADIUS.sm;

  return {
    height: "100%",
    minHeight: 0,
    // Same inset below the panel header as the documents and more panels.
    ".list-panel-search": {
      paddingBlock: space(SPACING.md)
    },
    ".list-panel-list": {
      minHeight: 0,
      overflowY: "auto" as const,
      paddingRight: space(SPACING.micro)
    },
    ".list-panel-item": {
      width: "100%",
      border: 0,
      color: textPrimary,
      cursor: "pointer" as const,
      padding: space(SPACING.xs),
      textAlign: "left" as const,
      ...selectableRowStyles(theme),
      "&.active": selectedRowStyles(theme)
    },
    ".list-panel-icon": {
      flexShrink: 0,
      color: textSecondary,
      fontSize: 20
    },
    ".rename-input": {
      width: "100%",
      background: "transparent",
      border: `1px solid ${primaryMain}`,
      borderRadius: roundedSm,
      color: "inherit",
      padding: `${getSpacingPx(SPACING.xs)} ${getSpacingPx(SPACING.md)}`,
      ...TYPOGRAPHY.sans.label,
      outline: "none"
    },
    // Date groups ("Today", "Last week") use the panel group title (DESIGN.md
    // §10): caption type, uppercase, muted, left-aligned with the rows.
    ".date-header-row": {
      width: "100%",
      padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.xs)}`
    },
    ".date-header": {
      ...EYEBROW,
      color: textSecondary,
      whiteSpace: "nowrap" as const
    }
  };
};
