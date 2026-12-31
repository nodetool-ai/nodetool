import { SPACING } from "@nodetool-ai/ui";

interface SectionThemeLike {
  fontSizeSmall?: string | number;
  vars?: { palette?: { divider?: string } };
  spacing: (...args: number[]) => string;
}

/** Shared frame for the right-panel sections: header inset and a bottom divider. */
export const sketchSectionSx = (theme: SectionThemeLike) => ({
  flexShrink: 0,
  fontSize: theme.fontSizeSmall,
  borderBottom: `1px solid ${theme.vars?.palette?.divider ?? "var(--nt-color-divider)"}`,
  "& > [role='button']": {
    padding: theme.spacing(SPACING.md, SPACING.lg)
  }
});
