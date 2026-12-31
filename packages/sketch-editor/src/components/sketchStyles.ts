/**
 * Shared design tokens and host-compatible style helpers for the Sketch Editor.
 *
 * Internal sketch-editor components use `@layer nt.editors` CSS rules in
 * `packages/sketch-editor/src/styles/*.css`. `settingRowChildrenSx` and
 * `sketchFieldSx` remain exported through `@nodetool-ai/sketch-editor/controls`
 * for web editor-host surfaces (`SketchModal`, `DirectGenLayerPanel`), using
 * framework-free `[data-nt-part]` / `.nt-*` hooks instead of `.Mui*` selectors.
 */

import {
  BORDER_RADIUS,
  CONTROL,
  SPACING,
  TYPOGRAPHY,
  getSpacingPx
} from "@nodetool-ai/ui";

// ─── Sketch layout dimensions ────────────────────────────────────────────────

export const SKETCH_SIZE = {
  /** Row min-height matches the thumbnail so the row background never shows
   *  above or below the thumbnail (flush top/bottom). */
  layerItemHeight: "32px",
  layerThumbnail: "32px"
} as const;

/** Thickness (CSS px) of the top and left canvas rulers. */
export const SKETCH_RULER_SIZE_PX = 20;

// ─── Z-Index Scale ───────────────────────────────────────────────────────────

export const SKETCH_Z_INDEX = {
  /** Dimension/zoom readout over canvas */ readout: 5,
  /** Resize handles around canvas */ handles: 6,
  /** Cursor overlay, selection ants */ overlay: 10,
  /** Guides and rulers over the canvas */ rulers: 11,
  /** Modal covering the editor */ modal: 9999,
  /** Popovers above the modal */ popover: 10001
} as const;

interface SettingRowThemeLike {
  vars?: {
    palette?: {
      text?: { primary?: string; secondary?: string };
      action?: { selected?: string; hover?: string };
    };
  };
}

/**
 * Shared `.setting-row` child styles for host containers wrapping sketch tool
 * settings (e.g. `SketchModal` header). Uses semantic `[data-nt-part]` and
 * `.nt-*` hooks with zero `.Mui*` class selectors.
 */
export const settingRowChildrenSx = (t?: SettingRowThemeLike) => {
  const textPrimary = t?.vars?.palette?.text?.primary ?? "var(--nt-color-text)";
  const textSecondary =
    t?.vars?.palette?.text?.secondary ?? "var(--nt-color-text-secondary)";
  const actionSelected =
    t?.vars?.palette?.action?.selected ?? "var(--nt-color-action-selected)";
  const actionHover =
    t?.vars?.palette?.action?.hover ?? "var(--nt-color-action-hover)";

  return {
    "& .setting-group": {
      display: "flex",
      alignItems: "center",
      flexWrap: "wrap",
      minWidth: 0,
      maxWidth: "100%",
      gap: getSpacingPx(SPACING.lg),
      minHeight: CONTROL.height.sm
    },
    "& .setting-row": {
      display: "flex",
      alignItems: "center",
      gap: getSpacingPx(SPACING.sm),
      minHeight: CONTROL.height.sm,
      "& .setting-value": {
        ...TYPOGRAPHY.mono.code,
        width: "36px",
        flexShrink: 0,
        textAlign: "left",
        color: textPrimary
      },
      "& .setting-label": {
        ...TYPOGRAPHY.sans.label,
        whiteSpace: "nowrap",
        color: textSecondary
      },
      "& .nt-slider": {
        width: "72px",
        minWidth: "56px",
        marginLeft: getSpacingPx(SPACING.micro),
        marginRight: getSpacingPx(SPACING.micro)
      }
    },
    "& .nt-toggle-group, & [data-nt-part='field']": {
      minHeight: CONTROL.height.sm
    },
    "& [data-nt-part='input']": {
      ...TYPOGRAPHY.sans.label,
      paddingTop: getSpacingPx(SPACING.xs),
      paddingBottom: getSpacingPx(SPACING.xs)
    },
    "& .setting-row--wide": {
      "& .nt-slider": {
        width: "112px",
        minWidth: "80px"
      }
    },
    "& .nt-toggle-group": {
      "& [data-nt-part='button']": {
        padding: `${getSpacingPx(SPACING.micro)} ${getSpacingPx(SPACING.md)}`,
        ...TYPOGRAPHY.sans.label,
        "&[data-nt-selected='true']": {
          backgroundColor: actionSelected,
          color: textPrimary,
          "&:hover": {
            backgroundColor: actionHover
          }
        }
      }
    }
  } as const;
};

/** Quiet editable surface. Hover, focus, and errors retain distinct outlines. */
export const sketchFieldSx = {
  backgroundColor: "action.hover",
  borderRadius: BORDER_RADIUS.sm,
  "& fieldset": { borderColor: "transparent" },
  "&:hover fieldset": { borderColor: "divider" },
  "&:focus-within fieldset": { borderColor: "primary.main" },
  "&:has([aria-invalid='true']) fieldset": { borderColor: "error.main" }
} as const;
