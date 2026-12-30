import {
  BORDER_RADIUS,
  MOTION,
  SPACING,
  Z_INDEX,
  getSpacingPx,
  EYEBROW
} from "../ui_primitives";

type StyleObject = Record<string, unknown>;

interface SettingsThemeLike {
  vars: {
    palette: {
      divider: string;
      text: { primary: string; secondary: string };
      primary: { main: string; light: string; contrastText: string };
      background: { default: string; paper: string };
      grey: { 900: string };
      action: {
        hover: string;
        selected: string;
        disabled: string;
        disabledBackground: string;
      };
      warning: { main: string; mainChannel: string };
    };
  };
  fontSizeBig: string | number;
  fontSizeNormal: string | number;
  fontSizeSmall: string | number;
  fontFamily2: string;
  getColorSchemeSelector: (scheme: "dark" | "light") => string;
  breakpoints: { down: (key: "sm") => string };
}

/**
 * Section rhythm constants — defined once so every settings panel uses the
 * same generous vertical cadence. All values resolve to canonical SPACING steps.
 */
const SECTION_GAP_PX = getSpacingPx(SPACING.xxxl); // 32px between major sections
const SECTION_HEADING_TOP_PX = getSpacingPx(SPACING.xxl); // 24px above divider-separated group headings
const HEADING_TO_CONTROLS_PX = getSpacingPx(SPACING.lg); // 12px between heading/intro and controls
const ROW_GAP_PX = getSpacingPx(SPACING.xl); // 16px between settings rows

/**
 * Readable content column widths inside the single full-width scrollport.
 * Form destinations cap at 780px; Models & providers widens to 900px so
 * provider cards (icon + meta + status + actions) stay comfortable.
 */
const CONTENT_MAX_WIDTH = "780px";
const CONTENT_MAX_WIDTH_PROVIDERS = "900px";

/** Cap form fields to a single readable measure so long URLs don't sprawl. */
const FIELD_MAX_WIDTH = "34em";

/* ------------------------------------------------------------------ */
/*  Shared chrome — `.settings-item`, `.settings-section`, `.description`,
 *  field width caps, headings, dividers. Defined once and imported by every
 *  settings panel that may render outside the SettingsMenu root (e.g.
 *  RemoteSettingsMenu, MCPSettingsMenu).
/* ------------------------------------------------------------------ */
export const getSharedSettingsStyles = (theme: SettingsThemeLike): StyleObject => ({
  display: "flex",
  flexDirection: "column",

  // Every section = heading (divider above, except the first) + optional
  // description + rows with consistent vertical spacing.
  ".settings-section": {
    backgroundColor: "transparent",
    borderRadius: 0,
    padding: 0,
    margin: `0 0 ${SECTION_GAP_PX}`,
    boxShadow: "none",
    border: "0 none",
    width: "100%",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: 0,
    "&:last-child": {
      marginBottom: 0
    }
  },
  // Divider above every group heading. The very first heading below a
  // destination header or inside a collapsed fold clears borderTop below.
  ".settings-heading": {
    display: "block",
    margin: `0 0 ${HEADING_TO_CONTROLS_PX}`,
    paddingTop: SECTION_HEADING_TOP_PX,
    borderTop: `1px solid ${theme.vars.palette.divider}`,
    fontSize: theme.fontSizeBig,
    fontWeight: 600,
    letterSpacing: "0.01em",
    lineHeight: 1.25,
    color: theme.vars.palette.text.primary
  },
  ".description": {
    marginTop: getSpacingPx(SPACING.xs),
    marginBottom: HEADING_TO_CONTROLS_PX,
    color: theme.vars.palette.text.secondary,
    fontSize: theme.fontSizeSmall,
    lineHeight: 1.5,
    maxWidth: "64ch"
  },
  "a": {
    color: theme.vars.palette.primary.main,
    [theme.getColorSchemeSelector("dark")]: {
      color: theme.vars.palette.primary.light
    },
    textDecoration: "none",
    transition: `color ${MOTION.normal}`,
    "&:hover": {
      color: theme.vars.palette.primary.light,
      textDecoration: "underline"
    }
  },
  // A single, consistent row rhythm for every settings row across every tab.
  ".settings-item": {
    padding: `${ROW_GAP_PX} 0`,
    "&:last-child": {
      paddingBottom: 0
    },
    "&:first-of-type": {
      paddingTop: 0
    },
    width: "100%",
    minWidth: 0,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: getSpacingPx(SPACING.lg),
    // Cap every MUI input on form tabs to one readable measure without overflow.
    ".MuiInputBase-root": {
      maxWidth: FIELD_MAX_WIDTH
    },
    ".MuiTextField-root": {
      width: "100%",
      maxWidth: FIELD_MAX_WIDTH
    },
    ".MuiFormControl-root": {
      width: "100%",
      maxWidth: FIELD_MAX_WIDTH
    },
    ".description": {
      color: theme.vars.palette.text.secondary,
      fontSize: theme.fontSizeSmall,
      margin: 0,
      padding: 0,
      maxWidth: "64ch",
      lineHeight: 1.5
    },
    "ul": {
      margin: `${getSpacingPx(SPACING.md)} 0 0`,
      padding: `0 0 0 ${getSpacingPx(SPACING.xxl)}`,
      listStyleType: "square",
      "li": {
        margin: `${getSpacingPx(SPACING.xs)} 0`,
        color: theme.vars.palette.text.secondary
      }
    }
  },

  ".settings-main-content": {
    padding: `${getSpacingPx(SPACING.md)} 0`,
    width: "100%",
    minWidth: 0
  },

  // Save bar for registry-driven sections.
  ".save-button-container": {
    position: "sticky",
    bottom: 0,
    zIndex: Z_INDEX.sticky,
    padding: `${getSpacingPx(SPACING.md)} 0`,
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: getSpacingPx(SPACING.md),
    background: `linear-gradient(transparent, ${theme.vars.palette.background.default} 30%)`,
    ".save-bar-message": {
      marginRight: "auto",
      color: theme.vars.palette.text.secondary
    }
  },

  ".save-button": {
    padding: `${getSpacingPx(SPACING.sm)} ${getSpacingPx(SPACING.xl)}`,
    fontFamily: theme.fontFamily2,
    color: theme.vars.palette.primary.contrastText,
    backgroundColor: theme.vars.palette.primary.main,
    borderRadius: BORDER_RADIUS.sm,
    textTransform: "none",
    fontSize: theme.fontSizeSmall,
    fontWeight: 500,
    "&:hover": {
      boxShadow: `0 2px 6px ${theme.vars.palette.grey[900]}33`
    }
  }
});

/* ------------------------------------------------------------------ */
/*  Main settings page chrome — page header, unified left nav rail,
 *  single full-width scrollport, destination headers, and mobile picker.
 *  Only rendered at the SettingsMenu root.
/* ------------------------------------------------------------------ */
export const settingsStyles = (theme: SettingsThemeLike): StyleObject => ({
  display: "flex",
  flexDirection: "column",
  flex: 1,
  minHeight: 0,
  width: "100%",
  // Merge the shared section/row chrome first so root shell rules stay authoritative.
  ...getSharedSettingsStyles(theme),

  ".settings-rail": {
    width: "240px",
    minWidth: "240px",
    backgroundColor: theme.vars.palette.background.default,
    borderRight: `1px solid ${theme.vars.palette.divider}`,
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    boxSizing: "border-box"
  },
  ".settings-rail-header": {
    display: "flex",
    flexDirection: "row",
    alignItems: "center",
    gap: getSpacingPx(SPACING.xs),
    padding: `${getSpacingPx(SPACING.lg)} ${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.sm)}`,
    flexShrink: 0
  },

  ".settings-mobile-nav": {
    display: "flex",
    flexDirection: "column",
    gap: getSpacingPx(SPACING.sm),
    padding: `${getSpacingPx(SPACING.lg)} ${getSpacingPx(SPACING.xl)}`,
    borderBottom: `1px solid ${theme.vars.palette.divider}`,
    backgroundColor: theme.vars.palette.background.default,
    // The section picker fills the row and the help link sits level with
    // the field, not with the field and its label together.
    ".settings-mobile-nav__row": {
      display: "flex",
      flexDirection: "row",
      alignItems: "flex-end",
      gap: getSpacingPx(SPACING.sm),
      "& > div": {
        flex: "1 1 0",
        minWidth: 0
      },
      "& > .docs-help-link": {
        flexShrink: 0
      }
    },
    ".MuiFormControl-root": {
      width: "100%"
    },
    ".MuiInputBase-root": {
      minHeight: "44px"
    }
  },

  ".settings-menu": {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
    width: "100%",
    fontSize: theme.fontSizeNormal
  },

  ".settings-container": {
    display: "flex",
    flexDirection: "row",
    flex: 1,
    minHeight: 0,
    overflow: "hidden"
  },

  // Unified left navigation rail: destinations + indented in-page anchors.
  ".settings-sidebar": {
    width: "100%",
    minWidth: 0,
    flex: 1,
    minHeight: 0,
    backgroundColor: theme.vars.palette.background.default,
    padding: `${getSpacingPx(SPACING.sm)} ${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.xl)}`,
    overflowY: "auto",
    display: "flex",
    flexDirection: "column",
    boxSizing: "border-box"
  },
  ".settings-nav-list": {
    display: "flex",
    flexDirection: "column",
    gap: getSpacingPx(SPACING.xs)
  },
  ".settings-nav-group": {
    display: "flex",
    flexDirection: "column",
    gap: getSpacingPx(SPACING.micro)
  },
  ".settings-nav-destination": {
    appearance: "none",
    background: "transparent",
    border: "0 none",
    width: "100%",
    textAlign: "left",
    fontFamily: "inherit",
    padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.lg)}`,
    cursor: "pointer",
    fontSize: theme.fontSizeSmall,
    lineHeight: 1.4,
    fontWeight: 500,
    color: theme.vars.palette.text.secondary,
    borderRadius: BORDER_RADIUS.sm,
    transition: MOTION.background,
    "&:hover": {
      color: theme.vars.palette.text.primary,
      backgroundColor: theme.vars.palette.action.hover
    },
    "&:focus-visible": {
      outline: `2px solid ${theme.vars.palette.primary.main}`,
      outlineOffset: "-2px"
    },
    "&.active": {
      color: theme.vars.palette.text.primary,
      fontWeight: 600,
      backgroundColor: theme.vars.palette.action.selected
    }
  },
  ".settings-nav-subitems": {
    display: "flex",
    flexDirection: "column",
    gap: getSpacingPx(SPACING.micro),
    margin: `${getSpacingPx(SPACING.xs)} 0 ${getSpacingPx(SPACING.sm)} ${getSpacingPx(SPACING.lg)}`,
    paddingLeft: getSpacingPx(SPACING.md),
    borderLeft: `1px solid ${theme.vars.palette.divider}`
  },
  ".settings-sidebar-footer": {
    marginTop: "auto",
    padding: `${getSpacingPx(SPACING.xl)} ${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.xs)}`
  },
  ".settings-sidebar-folder": {
    display: "flex",
    flexDirection: "column",
    "&:first-of-type .settings-sidebar-category": {
      marginTop: 0
    },
    "& + &": {
      marginTop: getSpacingPx(SPACING.xs)
    }
  },
  ".settings-sidebar-folder-items": {
    display: "flex",
    flexDirection: "column",
    paddingBottom: getSpacingPx(SPACING.xs)
  },
  ".settings-sidebar-item": {
    appearance: "none",
    background: "transparent",
    border: "0 none",
    width: "100%",
    textAlign: "left",
    fontFamily: "inherit",
    padding: `${getSpacingPx(SPACING.sm)} ${getSpacingPx(SPACING.xl)} ${getSpacingPx(SPACING.sm)} ${getSpacingPx(SPACING.xl)}`,
    cursor: "pointer",
    fontSize: theme.fontSizeSmall,
    lineHeight: 1.4,
    fontWeight: 400,
    color: theme.vars.palette.text.secondary,
    borderRadius: BORDER_RADIUS.sm,
    transition: MOTION.background,
    "&:hover": {
      color: theme.vars.palette.text.primary,
      backgroundColor: theme.vars.palette.action.hover
    },
    "&:focus-visible": {
      outline: `2px solid ${theme.vars.palette.primary.main}`,
      outlineOffset: "-2px"
    },
    "&.active": {
      color: theme.vars.palette.text.primary,
      fontWeight: 500,
      backgroundColor: theme.vars.palette.action.selected
    }
  },
  ".settings-sidebar-item.settings-sidebar-subitem": {
    position: "relative",
    padding: `${getSpacingPx(SPACING.sm)} ${getSpacingPx(SPACING.md)}`,
    borderLeft: "2px solid transparent",
    "&.active": {
      color: theme.vars.palette.text.primary,
      fontWeight: 600,
      backgroundColor: theme.vars.palette.action.selected,
      borderLeftColor: theme.vars.palette.primary.main
    }
  },
  ".settings-sidebar-category": {
    display: "block",
    margin: `${getSpacingPx(SPACING.lg)} 0 ${getSpacingPx(SPACING.xs)}`,
    padding: `0 ${getSpacingPx(SPACING.xl)}`,
    color: theme.vars.palette.text.secondary,
    ...EYEBROW,
    ".settings-sidebar-category-label": {
      display: "block"
    }
  },

  // Single full-width scrollport for every destination.
  ".settings-content": {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    padding: `${getSpacingPx(SPACING.xxl)} ${getSpacingPx(SPACING.xxxl)}`,
    overflowY: "auto",
    overflowX: "hidden",
    margin: 0,
    width: "100%",
    boxSizing: "border-box",
    "&::-webkit-scrollbar": {
      width: "8px"
    },
    "&::-webkit-scrollbar-track": {
      background: theme.vars.palette.background.paper
    },
    "&::-webkit-scrollbar-thumb": {
      background: theme.vars.palette.action.disabledBackground,
      borderRadius: BORDER_RADIUS.sm
    },
    "&::-webkit-scrollbar-thumb:hover": {
      background: theme.vars.palette.action.disabled
    }
  },

  ".settings-search-alts": {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: getSpacingPx(SPACING.md),
    margin: `0 0 ${getSpacingPx(SPACING.xl)}`,
    maxWidth: CONTENT_MAX_WIDTH
  },

  ".tab-panel": {
    padding: 0,
    fontSize: theme.fontSizeNormal,
    width: "100%",
    minWidth: 0
  },

  ".tab-panel-content": {
    width: "100%",
    maxWidth: CONTENT_MAX_WIDTH,
    minWidth: 0,
    margin: 0,
    paddingBottom: getSpacingPx(SPACING.xxxl)
  },

  ".tab-panel-content--wide": {
    maxWidth: CONTENT_MAX_WIDTH_PROVIDERS
  },

  // Consistent title + 1–2 sentence intro header at the top of every destination.
  ".settings-destination-header": {
    display: "flex",
    flexDirection: "column",
    gap: getSpacingPx(SPACING.xs),
    paddingBottom: getSpacingPx(SPACING.xl),
    marginBottom: getSpacingPx(SPACING.xxl),
    borderBottom: `1px solid ${theme.vars.palette.divider}`
  },
  ".settings-destination-title": {
    margin: 0,
    color: theme.vars.palette.text.primary,
    fontWeight: 600,
    lineHeight: 1.25
  },
  ".settings-destination-intro": {
    margin: 0,
    color: theme.vars.palette.text.secondary,
    fontSize: theme.fontSizeSmall,
    lineHeight: 1.5,
    maxWidth: "64ch"
  },

  ".settings-destination-body": {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    width: "100%"
  },

  // Restore first-heading no-borderTop rule so there is never a double divider
  // directly below `.settings-destination-header` or inside an Advanced fold.
  ".settings-destination-body > .settings-heading:first-child, .settings-destination-body > :first-child > .settings-heading:first-child, .settings-destination-body > :first-child > :first-child > .settings-heading:first-child, .settings-destination-body > :first-child > :first-child > :first-child > .settings-heading:first-child, .settings-destination-body > :first-child > .settings-section:first-of-type > .settings-heading:first-child": {
    borderTop: "none",
    paddingTop: 0
  },

  ".settings-advanced": {
    marginTop: SECTION_GAP_PX,
    paddingTop: getSpacingPx(SPACING.xl),
    borderTop: `1px solid ${theme.vars.palette.divider}`,
    ".MuiCollapse-wrapperInner > .settings-section:first-of-type > .settings-heading:first-child, .MuiCollapse-wrapperInner > :first-child > .settings-heading:first-of-type": {
      borderTop: "none",
      paddingTop: HEADING_TO_CONTROLS_PX
    }
  },

  // When a search hides every row in a General or About Updates section,
  // collapse the whole section (its heading lives inside it) so only matching
  // rows remain. Custom-component sections use `.settings-section--custom`.
  ".general-settings .settings-section:not(.settings-section--custom):not(:has(.settings-item)), .about-settings > .settings-section:not(:has(.settings-item))": {
    display: "none"
  },

  // Default Models rows (each: label, model select + clear, provider caption).
  ".default-models-list": {
    display: "flex",
    flexDirection: "column"
  },
  ".default-model-row": {
    display: "flex",
    flexDirection: "column",
    gap: getSpacingPx(SPACING.sm),
    padding: `${ROW_GAP_PX} 0`,
    "&:last-child": {
      paddingBottom: 0
    }
  },

  ".settings-header": {
    display: "flex",
    alignItems: "center",
    gap: getSpacingPx(SPACING.md)
  },

  ".MuiSwitch-root": {
    margin: 0
  },

  ".secrets": {
    backgroundColor: `rgba(${theme.vars.palette.warning.mainChannel} / 0.12)`,
    color: theme.vars.palette.text.primary,
    fontSize: theme.fontSizeNormal,
    marginTop: getSpacingPx(SPACING.lg),
    padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.xl)}`,
    borderRadius: BORDER_RADIUS.sm,
    display: "flex",
    alignItems: "center",
    gap: getSpacingPx(SPACING.md),
    border: `1px solid ${theme.vars.palette.warning.main}`
  },

  // Mobile (<600px): reclaim horizontal breathing room; sidebar is replaced by
  // `.settings-mobile-nav` SelectField picker with 44px touch targets.
  [theme.breakpoints.down("sm")]: {
    ".settings-content": {
      padding: getSpacingPx(SPACING.xl)
    },
    ".tab-panel-content, .tab-panel-content--wide": {
      maxWidth: "100%"
    }
  }
});
