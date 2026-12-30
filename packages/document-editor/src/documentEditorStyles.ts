/**
 * The page look of the document editor: a readable column, headings, lists,
 * task boxes, tables, quotes and code, all from theme tokens.
 */
import { codeHighlightTheme } from "./textEditor/codeHighlightTheme.js";
import { codeHighlightTokenStyles } from "./textEditor/codeHighlightStyles.js";
import {
  BORDER_RADIUS,
  FONT_SIZE_MONO,
  FONT_SIZE_SANS,
  FONT_WEIGHT,
  MOTION,
  SPACING,
  TYPOGRAPHY,
  Z_INDEX,
  getSpacingPx,
  reducedMotion
} from "@nodetool-ai/ui";

/** Lexical class names; the styles below give each one its look. */
export const DOCUMENT_THEME = {
  ...codeHighlightTheme,
  paragraph: "doc-paragraph",
  quote: "doc-quote",
  heading: {
    h1: "doc-h1",
    h2: "doc-h2",
    h3: "doc-h3",
    h4: "doc-h4",
    h5: "doc-h5",
    h6: "doc-h6"
  },
  list: {
    ul: "doc-ul",
    ol: "doc-ol",
    listitem: "doc-li",
    listitemChecked: "doc-li-checked",
    listitemUnchecked: "doc-li-unchecked",
    nested: { listitem: "doc-li-nested" }
  },
  link: "doc-link",
  text: {
    bold: "doc-bold",
    italic: "doc-italic",
    strikethrough: "doc-strike",
    underline: "doc-underline",
    code: "doc-inline-code"
  },
  table: "doc-table",
  tableRow: "doc-tr",
  tableCell: "doc-td",
  tableCellHeader: "doc-th"
};

const sp = getSpacingPx;

export const documentEditorStyles = (_theme?: unknown) => ({
    width: "100%",
    height: "100%",
    display: "flex",
    flexDirection: "column",
    backgroundColor: "var(--nt-color-bg)",
    ".doc-scroll": {
      flex: 1,
      minHeight: 0,
      overflowY: "auto",
      position: "relative",
      scrollbarWidth: "thin",
      scrollbarColor: "var(--nt-color-scroll-thumb) var(--nt-color-scroll-bg)"
    },
    ".doc-title-header": {
      flexShrink: 0,
      width: "100%",
      boxSizing: "border-box",
      padding: `${sp(SPACING.md)} ${sp(SPACING.xl)} ${sp(SPACING.sm)}`,
      borderBottom: "1px solid var(--nt-color-divider)",
      backgroundColor: "var(--nt-color-surface)",
      // The title sits on the page column, so its first letter lines up with
      // the body text below. The rename button's own inline padding (sm) is
      // taken off the page padding (xxl).
      "& > *": {
        maxWidth: "min(100%, calc(48rem * var(--doc-zoom, 1)))",
        margin: "0 auto",
        paddingInline: `calc(${sp(SPACING.xxl)} - ${sp(SPACING.sm)})`,
        boxSizing: "border-box"
      }
    },
    ".doc-title-text, .doc-title-input": {
      fontFamily: "var(--fontFamily1)",
      fontSize: `calc(${FONT_SIZE_SANS.title} * 2)`,
      fontWeight: FONT_WEIGHT.semibold,
      lineHeight: 1.2,
      letterSpacing: "-0.02em",
      color: "var(--nt-color-text)"
    },
    ".doc-change-modified, .doc-change-inserted": {
      boxShadow: "inset 3px 0 0 var(--nt-color-primary)",
      paddingLeft: sp(SPACING.md),
      marginLeft: `-${sp(SPACING.md)}`,
      borderRadius: BORDER_RADIUS.xs,
      transition: MOTION.background,
      ...reducedMotion({ transition: MOTION.none })
    },
    ".doc-change-inserted": {
      backgroundColor: "var(--nt-color-action-hover)"
    },
    ".doc-persistent-selection": {
      position: "absolute",
      pointerEvents: "none",
      userSelect: "none",
      borderRadius: BORDER_RADIUS.xs,
      backgroundColor: "color-mix(in srgb, var(--nt-color-primary) 24%, transparent)",
      zIndex: Z_INDEX.raised
    },
    ".doc-page": {
      maxWidth: "min(100%, calc(48rem * var(--doc-zoom, 1)))",
      margin: "0 auto",
      padding: `${sp(SPACING.xxl)} ${sp(SPACING.xxl)} ${sp(SPACING.xxxl)}`,
      position: "relative"
    },
    ".doc-input": {
      outline: "none",
      minHeight: "50vh",
      color: "var(--nt-color-text)",
      ...TYPOGRAPHY.sans.body,
      fontSize: `calc(${FONT_SIZE_SANS.body} * var(--doc-zoom, 1))`,
      lineHeight: 1.65,
      caretColor: "var(--nt-color-primary)",
      userSelect: "text"
    },
    ".doc-placeholder": {
      position: "absolute",
      top: sp(SPACING.xxl),
      left: sp(SPACING.xxl),
      color: "var(--nt-color-text-disabled)",
      pointerEvents: "none",
      userSelect: "none",
      ...TYPOGRAPHY.sans.body,
      fontSize: `calc(${FONT_SIZE_SANS.body} * var(--doc-zoom, 1))`,
      lineHeight: 1.65
    },
    ".doc-paragraph": { margin: `0 0 ${sp(SPACING.lg)}` },
    ".doc-h1, .doc-h2, .doc-h3, .doc-h4, .doc-h5, .doc-h6": {
      fontWeight: FONT_WEIGHT.semibold,
      lineHeight: 1.3,
      margin: `${sp(SPACING.xl)} 0 ${sp(SPACING.md)}`
    },
    ".doc-h1": {
      fontSize: `calc(${FONT_SIZE_SANS.title} * 1.6 * var(--doc-zoom, 1))`
    },
    ".doc-h2": {
      fontSize: `calc(${FONT_SIZE_SANS.title} * 1.3 * var(--doc-zoom, 1))`
    },
    ".doc-h3": {
      fontSize: `calc(${FONT_SIZE_SANS.title} * var(--doc-zoom, 1))`
    },
    ".doc-h4, .doc-h5, .doc-h6": {
      fontSize: `calc(${FONT_SIZE_SANS.body} * var(--doc-zoom, 1))`
    },
    ".doc-quote": {
      margin: `0 0 ${sp(SPACING.lg)}`,
      paddingLeft: sp(SPACING.lg),
      borderLeft: `${sp(SPACING.micro)} solid var(--nt-color-divider)`,
      color: "var(--nt-color-text-secondary)"
    },
    ".doc-ul, .doc-ol": {
      margin: `0 0 ${sp(SPACING.lg)}`,
      paddingLeft: sp(SPACING.xxl)
    },
    ".doc-li": { margin: `${sp(SPACING.micro)} 0` },
    ".doc-li-nested": { listStyleType: "none" },
    ".doc-li-checked, .doc-li-unchecked": {
      position: "relative",
      listStyleType: "none",
      marginLeft: `-${sp(SPACING.xl)}`,
      paddingLeft: sp(SPACING.xxl),
      outline: "none",
      "&::before": {
        content: '""',
        position: "absolute",
        left: 0,
        top: "0.3em",
        width: "1em",
        height: "1em",
        cursor: "pointer",
        borderRadius: BORDER_RADIUS.xs,
        border: "1px solid var(--nt-color-text-secondary)",
        transition: MOTION.background
      }
    },
    ".doc-li-checked": {
      color: "var(--nt-color-text-secondary)",
      textDecoration: "line-through",
      "&::before": {
        backgroundColor: "var(--nt-color-primary)",
        borderColor: "var(--nt-color-primary)"
      },
      "&::after": {
        content: '""',
        position: "absolute",
        left: "0.35em",
        top: "0.45em",
        width: "0.3em",
        height: "0.55em",
        cursor: "pointer",
        borderRight: "2px solid var(--nt-color-primary-contrast)",
        borderBottom: "2px solid var(--nt-color-primary-contrast)",
        transform: "rotate(45deg)"
      }
    },
    ".doc-link": {
      color: "var(--palette-c_link, var(--nt-color-primary))",
      textDecoration: "underline",
      cursor: "pointer"
    },
    ".doc-bold": { fontWeight: 600 },
    ".doc-italic": { fontStyle: "italic" },
    ".doc-strike": { textDecoration: "line-through" },
    ".doc-underline": { textDecoration: "underline" },
    ".doc-inline-code": {
      ...TYPOGRAPHY.mono.code,
      fontSize: `calc(${FONT_SIZE_MONO.code} * var(--doc-zoom, 1))`,
      backgroundColor: "var(--nt-color-action-selected)",
      padding: `${sp(SPACING.micro)} ${sp(SPACING.xs)}`,
      borderRadius: BORDER_RADIUS.sm
    },
    ".doc-table": {
      borderCollapse: "collapse",
      margin: `0 0 ${sp(SPACING.lg)}`,
      width: "100%",
      tableLayout: "fixed"
    },
    ".doc-td, .doc-th": {
      border: "1px solid var(--nt-color-divider)",
      padding: `${sp(SPACING.xs)} ${sp(SPACING.md)}`,
      verticalAlign: "top",
      textAlign: "left",
      "& p": { margin: 0 }
    },
    ".doc-th": {
      fontWeight: FONT_WEIGHT.semibold,
      backgroundColor: "var(--nt-color-action-hover)"
    },
    ...codeHighlightTokenStyles(),
    ".editor-code": {
      ...codeHighlightTokenStyles()[".editor-code"],
      fontSize: `calc(${FONT_SIZE_MONO.code} * var(--doc-zoom, 1))`,
      borderRadius: BORDER_RADIUS.md,
      margin: `0 0 ${sp(SPACING.lg)}`
    },
    ".doc-paper-white": {
      backgroundColor: "var(--palette-common-white)",
      color: "var(--palette-common-black)"
    },
    ".doc-paper-gray": {
      backgroundColor: "color-mix(in srgb, var(--palette-common-white) 90%, var(--palette-common-black))",
      color: "var(--palette-common-black)"
    },
    ".doc-paper-white, .doc-paper-gray": {
      ".doc-input": {
        color: "var(--palette-common-black)"
      },
      ".doc-placeholder": {
        color: "color-mix(in srgb, var(--palette-common-black) 42%, transparent)"
      },
      ".doc-quote": {
        color: "color-mix(in srgb, var(--palette-common-black) 65%, transparent)",
        borderLeftColor: "color-mix(in srgb, var(--palette-common-black) 20%, transparent)"
      },
      ".doc-li-checked": {
        color: "color-mix(in srgb, var(--palette-common-black) 55%, transparent)"
      },
      ".doc-li-unchecked::before": {
        borderColor: "color-mix(in srgb, var(--palette-common-black) 55%, transparent)"
      },
      ".doc-inline-code": {
        backgroundColor: "color-mix(in srgb, var(--palette-common-black) 8%, transparent)"
      },
      ".doc-td, .doc-th": {
        borderColor: "color-mix(in srgb, var(--palette-common-black) 18%, transparent)"
      },
      ".doc-th": {
        backgroundColor: "color-mix(in srgb, var(--palette-common-black) 6%, transparent)"
      },
      ".doc-link": {
        color: "var(--palette-primary-dark, var(--nt-color-primary))"
      }
    }
  } as const);
