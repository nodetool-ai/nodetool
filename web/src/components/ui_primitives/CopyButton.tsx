import { forwardRef, memo, useCallback } from "react";
import { CopyButton as Copy, type CopyButtonProps } from "@nodetool-ai/ui-mui-compat";
import { useClipboard } from "../../hooks/browser/useClipboard";

export type { CopyButtonProps };

export const CopyButton = memo(forwardRef<HTMLButtonElement, CopyButtonProps>(function CopyButton(props, ref) {
  const { writeClipboard } = useClipboard();
  const copy = useCallback((text: string) => writeClipboard(text, true), [writeClipboard]);
  return <Copy ref={ref} writeClipboard={copy} {...props} />;
}));
