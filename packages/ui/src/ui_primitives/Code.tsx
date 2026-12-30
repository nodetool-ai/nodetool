/**
 * Code
 *
 * Inline code: a command, a path, a flag, an identifier or a literal value
 * inside running text. Mono type at the size of the surrounding text, on a
 * quiet tinted chip. Use it instead of a bare `<code>` or a hand-set
 * `fontFamily2`. For several lines use `CodeBlock`.
 *
 * @example
 * <Text>Set <Code>NODETOOL_MCP=1</Code> and restart.</Text>
 */

import { forwardRef, memo, type CSSProperties, type ReactNode } from "react";
import { joinClassNames } from "./Box.js";

export interface CodeProps {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}

const CodeInternal = forwardRef<HTMLElement, CodeProps>(function Code(
  { children, className, style },
  ref
) {
  return (
    <code ref={ref} className={joinClassNames("nt-code", className)} style={style}>
      {children}
    </code>
  );
});

export const Code = memo(CodeInternal);
Code.displayName = "Code";
