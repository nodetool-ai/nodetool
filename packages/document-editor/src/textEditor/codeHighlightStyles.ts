import type { Theme } from "@nodetool-ai/ui/legacy";
import {
  BORDER_RADIUS,
  TYPOGRAPHY,
  getSpacingPx,
  SPACING
} from "@nodetool-ai/ui";

// Returns CSS styles for Lexical code highlighting tokens using the provided theme.
export const codeHighlightTokenStyles = (theme: Theme) => ({
  ".editor-code": {
    backgroundColor: theme.vars.palette.background.default,
    ...TYPOGRAPHY.mono.code,
    display: "block",
    padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.lg)}`,
    margin: `${getSpacingPx(SPACING.md)} 0`,
    borderRadius: BORDER_RADIUS.md,
    tabSize: 2,
    overflow: "auto"
  },

  ".token.comment, .token.prolog, .token.doctype, .token.cdata": {
    color: theme.vars.palette.text.secondary
  },
  ".token.punctuation": { color: theme.vars.palette.text.primary },
  ".token.property, .token.tag, .token.constant, .token.symbol": {
    color: theme.vars.palette.primary.main
  },
  ".token.boolean, .token.number": { color: theme.vars.palette.success.main },
  ".token.string, .token.char, .token.attr-value": {
    color: theme.vars.palette.warning.main
  },
  ".token.operator, .token.entity, .token.url": {
    color: theme.vars.palette.text.primary
  },
  ".token.keyword": { color: theme.vars.palette.primary.main },
  ".token.function, .token.class-name": { color: theme.vars.palette.info.main },
  ".token.regex": { color: theme.vars.palette.error.main },
  ".token.important": { color: theme.vars.palette.warning.light },
  ".token.atrule, .token.attr-name, .token.selector": {
    color: theme.vars.palette.secondary.main
  }
});
