import React, { forwardRef } from "react";
import {
  type BoxProps,
  type CssVarStyle,
  joinClassNames
} from "./Box.js";
import { SPACING, getSpacingPx } from "./spacing.js";

export interface TreeRowProps extends Omit<BoxProps, "color"> {
  /** Nesting level within the editor's tree. */
  depth?: number;
  /** Padding before the first level, in theme spacing units. */
  baseIndent?: number;
  /** Additional padding per level, in theme spacing units. */
  indentStep?: number;
  selected?: boolean;
  interactive?: boolean;
  /** Native button type when rendered with component="button". */
  type?: "button" | "submit" | "reset";
}

/** Shared row surface for editor trees. Editors own selection and drag behavior. */
export const TreeRow = forwardRef<HTMLDivElement, TreeRowProps>(function TreeRow(
  {
    depth = 0,
    baseIndent = SPACING.md,
    indentStep = SPACING.md,
    selected = false,
    interactive = false,
    component,
    className,
    style,
    children,
    ...rest
  },
  ref
) {
  const indentUnits = baseIndent + depth * indentStep;
  const mergedStyle: CssVarStyle = {
    ...(indentUnits !== SPACING.md
      ? { "--nt-tree-row-pl": getSpacingPx(indentUnits) }
      : undefined),
    ...style
  };

  return React.createElement(
    component ?? "div",
    {
      ref,
      className: joinClassNames(
        "nt-tree-row",
        selected && "nt-tree-row--selected",
        interactive && "nt-tree-row--interactive",
        className
      ),
      style: Object.keys(mergedStyle).length > 0 ? mergedStyle : undefined,
      ...rest
    },
    children
  );
});

TreeRow.displayName = "TreeRow";
