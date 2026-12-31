import {
  BORDER_RADIUS,
  TYPOGRAPHY,
  getSpacingPx,
  SPACING
} from "@nodetool-ai/ui";

// Returns CSS styles for Lexical code highlighting tokens using design tokens.
export const codeHighlightTokenStyles = (_theme?: unknown) => ({
  ".editor-code": {
    backgroundColor: "var(--nt-color-bg)",
    ...TYPOGRAPHY.mono.code,
    display: "block",
    padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.lg)}`,
    margin: `${getSpacingPx(SPACING.md)} 0`,
    borderRadius: BORDER_RADIUS.md,
    tabSize: 2,
    overflow: "auto"
  },

  ".token.comment, .token.prolog, .token.doctype, .token.cdata": {
    color: "var(--nt-color-text-secondary)"
  },
  ".token.punctuation": { color: "var(--nt-color-text)" },
  ".token.property, .token.tag, .token.constant, .token.symbol": {
    color: "var(--nt-color-primary)"
  },
  ".token.boolean, .token.number": { color: "var(--nt-color-success)" },
  ".token.string, .token.char, .token.attr-value": {
    color: "var(--nt-color-warning)"
  },
  ".token.operator, .token.entity, .token.url": {
    color: "var(--nt-color-text)"
  },
  ".token.keyword": { color: "var(--nt-color-primary)" },
  ".token.function, .token.class-name": { color: "var(--nt-color-info)" },
  ".token.regex": { color: "var(--nt-color-error)" },
  ".token.important": { color: "var(--nt-color-warning)" },
  ".token.atrule, .token.attr-name, .token.selector": {
    color: "var(--nt-color-secondary)"
  }
});
