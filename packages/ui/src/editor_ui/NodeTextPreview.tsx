/**
 * NodeTextPreview
 *
 * Static stand-in for a multiline node text field. It renders the text only,
 * so it takes no wheel, pan, or drag events from the canvas. A click or
 * Enter asks the owner to swap in the real text field.
 */

import {
  memo,
  useCallback,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type Ref
} from "react";
import { useTranslation } from "react-i18next";
import type { SxProps, Theme } from "@mui/material/styles";
import { Box, hasEmotionClassName } from "../ui_primitives/Box.js";
import { cn } from "./editorUtils.js";

export interface NodeTextPreviewProps {
  value: string;
  /** Called with the caret offset under the click, or null for keyboard. */
  onActivate: (caretOffset: number | null) => void;
  ariaLabel: string;
  minRows?: number;
  maxRows?: number;
  tabIndex?: number;
  className?: string;
  sx?: SxProps<Theme>;
  ref?: Ref<HTMLDivElement>;
}

// Match the node text field: its text sets 1.5em lines, and each row sizes
// from the field's 1.7em minimum height rounded up to a pixel.
const ROW_HEIGHT_EM = 1.7;

/** Text offset under a click, when the click lands in the preview's text. */
const caretOffsetAt = (event: MouseEvent<HTMLElement>): number | null => {
  const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
  if (!range || !event.currentTarget.contains(range.startContainer)) {
    return null;
  }
  return range.startOffset;
};

export function NodeTextPreview({
  value,
  onActivate,
  ariaLabel,
  minRows,
  maxRows,
  tabIndex = 0,
  className,
  sx,
  ref
}: NodeTextPreviewProps) {
  const { t } = useTranslation();

  const handleClick = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      onActivate(caretOffsetAt(event));
    },
    [onActivate]
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onActivate(null);
      }
    },
    [onActivate]
  );

  const rowHeightStyle: CSSProperties | undefined =
    minRows !== undefined || maxRows !== undefined
      ? {
          minHeight:
            minRows === undefined
              ? undefined
              : `round(up, ${minRows * ROW_HEIGHT_EM}em + 2 * var(--nt-space-xs), 1px)`,
          maxHeight:
            maxRows === undefined
              ? undefined
              : `round(up, ${maxRows * ROW_HEIGHT_EM}em + 2 * var(--nt-space-xs), 1px)`
        }
      : undefined;

  const effectiveAriaLabel =
    ariaLabel || t("i18n-next60.editorUi.textPreview.editText");
  const mergedClassName = cn(
    "nt-node-text-preview node-text-preview",
    className
  );

  if (sx !== undefined || hasEmotionClassName(className)) {
    return (
      <Box
        ref={ref}
        role="button"
        aria-label={effectiveAriaLabel}
        tabIndex={tabIndex}
        className={mergedClassName}
        style={rowHeightStyle}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        sx={sx}
      >
        {value}
      </Box>
    );
  }

  return (
    <div
      ref={ref}
      role="button"
      aria-label={effectiveAriaLabel}
      tabIndex={tabIndex}
      className={mergedClassName}
      style={rowHeightStyle}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      {value}
    </div>
  );
}

export default memo(NodeTextPreview);
