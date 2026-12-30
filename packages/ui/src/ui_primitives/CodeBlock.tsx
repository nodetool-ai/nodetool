/**
 * CodeBlock
 *
 * A block of preformatted text: tool arguments, a stack trace, a JSON result,
 * a script body. Mono type on the default background with a hairline border,
 * wrapping long lines and scrolling past `maxHeight`. An optional header
 * carries the language and a copy button.
 *
 * @example
 * <CodeBlock>{JSON.stringify(args, null, 2)}</CodeBlock>
 * <CodeBlock language="js" copyable tone="error">{stack}</CodeBlock>
 */

import { forwardRef, memo } from "react";
import { Box as MuiBox } from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";
import { type CssVarStyle, hasEmotionClassName, joinClassNames } from "./Box.js";
import { CopyButton } from "./CopyButton.js";
import { BORDER_RADIUS } from "./tokens.js";

export interface CodeBlockProps {
  /** The text to show, verbatim. */
  children: string;
  /** Shown in the header, lowercase. */
  language?: string;
  /** Adds a copy button to the header. */
  copyable?: boolean;
  /** `error` tints the text for a failure message. */
  tone?: "default" | "error";
  /** Scroll past this height. Any CSS length, e.g. `"20rem"`. */
  maxHeight?: string;
  /** Wrap long lines (default). Off keeps lines intact and scrolls sideways. */
  wrap?: boolean;
  className?: string;
  sx?: SxProps<Theme>;
}

const CodeBlockInternal = forwardRef<HTMLDivElement, CodeBlockProps>(
  function CodeBlock(
    {
      children,
      language,
      copyable = false,
      tone = "default",
      maxHeight = "20rem",
      wrap = true,
      className,
      sx
    },
    ref
  ) {
    const hasHeader = Boolean(language) || copyable;
    const preStyle: CssVarStyle | undefined =
      maxHeight !== "20rem" ? { "--nt-code-block-max-height": maxHeight } : undefined;

    const inner = (
      <>
        {hasHeader && (
          <div className="nt-code-block__header">
            <span>{language ?? ""}</span>
            {copyable && <CopyButton value={children} />}
          </div>
        )}
        <pre
          className={joinClassNames(
            "nt-code-block__pre",
            tone === "error" && "nt-code-block__pre--error",
            !wrap && "nt-code-block__pre--nowrap"
          )}
          style={preStyle}
        >
          {children}
        </pre>
      </>
    );

    if (sx !== undefined || hasEmotionClassName(className)) {
      return (
        <MuiBox
          ref={ref}
          className={className}
          sx={[
            (theme) => ({
              minWidth: 0,
              maxWidth: "100%",
              border: `1px solid ${theme.vars.palette.divider}`,
              borderRadius: BORDER_RADIUS.sm,
              backgroundColor: theme.vars.palette.background.default,
              overflow: "hidden"
            }),
            ...(Array.isArray(sx) ? sx : [sx])
          ]}
        >
          {inner}
        </MuiBox>
      );
    }

    return (
      <div ref={ref} className={joinClassNames("nt-code-block", className)}>
        {inner}
      </div>
    );
  }
);

export const CodeBlock = memo(CodeBlockInternal);
CodeBlock.displayName = "CodeBlock";
