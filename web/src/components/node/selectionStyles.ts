import type React from "react";
import { NODE_COLLAPSED_BASE_NODE_SX } from "../../styles/collapsedNodeTokens";
import { MOTION } from "../ui_primitives";

type BaseNodeSelectionStyleArgs = {
  selected: boolean;
  isFocused: boolean;
  isLoading: boolean;
  /** Ambient liveness ring is showing (node active in other, non-focused runs). */
  hasAmbientRing?: boolean;
  hasParent: boolean;
  hasToggleableResult: boolean;
  baseColor: string | undefined;
  parentColor: string | null;
  theme?: unknown;
  minHeight: number;
  /** Header-only layout; must override `height: 100%` so global `.node-body.collapsed` can take effect visually */
  collapsed?: boolean;
};

const CRISP_NO_BLUR_STYLES = {
  backdropFilter: "none",
  WebkitBackdropFilter: "none",
  filter: "none"
} as const;

export const getPreviewNodeSelectionSx = (
  _themeOrSelected: unknown,
  selected?: boolean
): React.CSSProperties => {
  const isSelected =
    typeof _themeOrSelected === "boolean" ? _themeOrSelected : Boolean(selected);
  return {
    display: "flex",
    border: `1px solid ${
      isSelected
        ? "var(--palette-grey-100, var(--nt-color-text))"
        : "var(--nt-color-divider)"
    }`,
    boxShadow: "var(--nt-shadow-sm)",
    backgroundColor: "var(--c_node_bg)",
    ...CRISP_NO_BLUR_STYLES
  };
};

export const getOutputNodeSelectionSx = (
  _themeOrSelected: unknown,
  selected?: boolean
): React.CSSProperties => {
  const isSelected =
    typeof _themeOrSelected === "boolean" ? _themeOrSelected : Boolean(selected);
  return {
    display: "flex",
    border: `1px solid ${
      isSelected
        ? "color-mix(in srgb, var(--nt-color-info) 82%, white 18%)"
        : "var(--nt-color-divider)"
    }`,
    boxShadow: "var(--nt-shadow-sm)",
    backgroundColor: "var(--c_node_bg)",
    ...CRISP_NO_BLUR_STYLES
  };
};

export const getBaseNodeSelectionStyles = ({
  selected,
  isFocused,
  isLoading,
  hasParent,
  baseColor,
  parentColor,
  minHeight,
  collapsed = false
}: BaseNodeSelectionStyleArgs): React.CSSProperties & Record<string, unknown> => {
  const resolvedBaseColor = baseColor || "var(--nt-color-primary)";
  // One 1px hairline marks the node edge in every state, so the box and the
  // handle positions never shift. Selection and focus only recolor it. The
  // run rings paint outside the node and keep the edge free.
  const borderColor = isFocused
    ? "var(--nt-color-warning)"
    : selected
      ? resolvedBaseColor
      : hasParent
        ? "color-mix(in srgb, var(--c_node_header_bg_group) 82%, var(--nt-color-primary) 18%)"
        : "var(--nt-color-divider)";

  const sizeStyles = collapsed
    ? NODE_COLLAPSED_BASE_NODE_SX
    : {
        height: "100%" as const,
        minHeight,
        overflow: "visible" as const
      };

  return {
    display: "flex",
    ...sizeStyles,
    border: `1px ${isFocused ? "dashed" : "solid"} ${borderColor}`,
    boxShadow: selected ? "var(--nt-shadow-sm)" : "none",
    outline: "none",
    backgroundColor:
      hasParent && !isLoading
        ? (parentColor ?? undefined)
        : "var(--c_node_bg)",
    backgroundImage: "none",
    borderRadius: "var(--nt-radius-node)",
    transition: `${MOTION.shadow}, ${MOTION.border}`,
    "--node-primary-color": resolvedBaseColor,
    ...CRISP_NO_BLUR_STYLES
  };
};
