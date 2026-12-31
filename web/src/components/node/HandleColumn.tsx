/**
 * HandleColumn
 *
 * Vertical column of `HandleOnlyField`s pinned to the left edge of a
 * node body. Used by both the generic body and `ContentCardBody` to
 * render properties classified as `inputFields` — handle dots only,
 * evenly distributed top-to-bottom.
 *
 * Zero-width so it doesn't steal horizontal space from the main body
 * content. Pointer events re-enabled per child so handles stay
 * interactive while the body itself can stay click-through-friendly.
 */

import React, { memo } from "react";

import { Property } from "../../stores/ApiTypes";
import type { Edge } from "@xyflow/react";
import HandleOnlyField from "./HandleOnlyField";
import "./HandleColumn.css";

const HANDLE_ROW_HEIGHT = 18;
/** Space between two handle rows: the row margin plus the column gap, px. */
const HANDLE_ROW_SPACING = 10;

/**
 * Height a floating column of `count` handles takes, px. A body that bounds
 * the column (the content card's preview area) grows to at least this so the
 * last handles are not cut off below the node.
 */
export const handleColumnHeight = (count: number): number =>
  count * HANDLE_ROW_HEIGHT + Math.max(0, count - 1) * HANDLE_ROW_SPACING;

interface HandleColumnProps {
  id: string;
  properties: Property[];
  /** Edges connected to this node (used to flag is-connected per property) */
  connectedEdges?: Edge[];
  className?: string;
  /**
   * `"floating"` (default) pins the column absolutely to the left edge — used
   * when the column overlays a preview area (content card, bespoke bodies).
   * `"stacked"` takes flow space instead, so the input handles reserve a band
   * above sibling inline-field rows in the generic body and don't crowd their
   * handles. `"header"` pins the column so its first handle centers on the
   * node header row — for bodies that render the header themselves.
   */
  layout?: "floating" | "stacked" | "header";
}

const HandleColumnImpl: React.FC<HandleColumnProps> = ({
  id,
  properties,
  connectedEdges,
  className,
  layout = "floating"
}) => {
  if (properties.length === 0) {
    return null;
  }

  const isConnected = (handleName: string): boolean =>
    !!connectedEdges?.some(
      (edge) => edge.target === id && edge.targetHandle === handleName
    );

  return (
    <div
      className={`handle-column${
        layout === "floating" ? "" : ` handle-column--${layout}`
      } ${className ?? ""}`}
    >
      {properties.map((property) => (
        <HandleOnlyField
          key={property.name}
          id={id}
          property={property}
          isConnected={isConnected(property.name)}
        />
      ))}
    </div>
  );
};

export const HandleColumn = memo(HandleColumnImpl);
HandleColumn.displayName = "HandleColumn";

export default HandleColumn;
