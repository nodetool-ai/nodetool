/**
 * Icon with label and optional shortcut chip
 */

import React, { memo } from "react";
import { FlexRow, Text, Box } from "@nodetool-ai/ui";

export interface SketchToolIconLabelProps {
  /** Rendered icon. */
  icon: React.ReactNode;
  /** Tool name; displayed uppercase. */
  label: string;
  /** `column`: well full width, label below. `row`: fixed well, label to the right (e.g. header). */
  direction: "column" | "row";
  /** Smaller wells and type (tool grid tiles). */
  compact?: boolean;
  /** Corner chip; hidden until tile hover/focus or `selected` (see ToolGridButton). */
  shortcut?: string;
  /** Highlight well border (selected tool tile). */
  selected?: boolean;
  className?: string;
}

function SketchToolIconLabel({
  icon,
  label,
  direction,
  compact = false,
  shortcut,
  selected = false,
  className
}: SketchToolIconLabelProps) {
  const row = direction === "row";

  const shortcutClass = [
    "sketch-tool-icon-label__shortcut",
    "nt-sketch-tool-icon-label__shortcut",
    compact ? "nt-sketch-tool-icon-label__shortcut--compact" : "",
    selected ? "nt-sketch-tool-icon-label__shortcut--selected" : ""
  ]
    .filter(Boolean)
    .join(" ");

  const wellClass = [
    "sketch-tool-icon-label__well",
    "nt-sketch-tool-icon-label__well",
    row
      ? "nt-sketch-tool-icon-label__well--row"
      : compact
        ? "nt-sketch-tool-icon-label__well--compact"
        : ""
  ]
    .filter(Boolean)
    .join(" ");

  const labelClass = [
    "sketch-tool-icon-label__label",
    "nt-sketch-tool-icon-label__label",
    row ? "nt-sketch-tool-icon-label__label--row" : "",
    compact && !row ? "nt-sketch-tool-icon-label__label--compact" : ""
  ]
    .filter(Boolean)
    .join(" ");

  const rootClass = [
    "sketch-tool-icon-label",
    "nt-sketch-tool-icon-label",
    row ? "nt-sketch-tool-icon-label--row" : "",
    compact && !row ? "nt-sketch-tool-icon-label--compact" : "",
    className
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <Box className={rootClass}>
      {shortcut ? (
        <Box component="span" className={shortcutClass}>
          {shortcut}
        </Box>
      ) : null}
      <FlexRow className={wellClass} align="center" justify="center">
        {icon}
      </FlexRow>
      <Text component="span" className={labelClass}>
        {label}
      </Text>
    </Box>
  );
}

export default memo(SketchToolIconLabel);
