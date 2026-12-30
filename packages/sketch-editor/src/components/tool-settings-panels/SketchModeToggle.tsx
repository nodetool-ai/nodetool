/**
 * Sketch mode-toggle primitives.
 *
 * Thin wrapper around the `ToggleGroup` / `ToggleOption` UI primitives that
 * applies the sketch tool-settings panel sizing (compact, small font). All
 * tool option panels use these so the mode pickers look identical across
 * brush / shape / select / gradient / segment / pen-pressure panels.
 *
 * Variants:
 *   - default  → text-label buttons (Round / Soft / Linear / Radial / ...)
 *   - "icon"   → icon-only buttons with tighter padding (select-tool modes)
 */

import React, { memo } from "react";
import {
  ToggleGroup,
  ToggleOption,
  type ToggleGroupProps,
  type ToggleOptionProps
} from "@nodetool-ai/ui";

export type SketchModeToggleProps = Omit<ToggleGroupProps, "size">;

const SketchModeToggleInternal: React.FC<SketchModeToggleProps> = ({
  exclusive = true,
  className,
  ...props
}) => (
  <ToggleGroup
    size="small"
    exclusive={exclusive}
    className={
      className ? `nt-sketch-mode-toggle ${className}` : "nt-sketch-mode-toggle"
    }
    {...props}
  />
);

export const SketchModeToggle = memo(SketchModeToggleInternal);
SketchModeToggle.displayName = "SketchModeToggle";

interface SketchModeOptionProps extends Omit<ToggleOptionProps, "sx"> {
  /** "text" (default) or "icon" — icon variant uses tighter padding. */
  variant?: "text" | "icon";
}

const SketchModeOptionInternal: React.FC<SketchModeOptionProps> = ({
  variant = "text",
  className,
  ...props
}) => {
  const variantClass =
    variant === "icon"
      ? "nt-sketch-mode-option nt-sketch-mode-option--icon"
      : "nt-sketch-mode-option";
  return (
    <ToggleOption
      {...props}
      className={className ? `${variantClass} ${className}` : variantClass}
    />
  );
};

export const SketchModeOption = memo(SketchModeOptionInternal);
SketchModeOption.displayName = "SketchModeOption";
